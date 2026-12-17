# SPDX-License-Identifier: Apache-2.0
"""Optional local CPU adapter. NumPy arrays use (tokens, heads, channels)."""
import json
import subprocess
from contextlib import contextmanager
from pathlib import Path

import numpy as np


@contextmanager
def planner():
    """Keep one local Node process warm. Every request builds a fresh verified plan."""
    script = Path(__file__).with_name('attention-layout.mjs')
    with subprocess.Popen(['node', str(script)], text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as child:
        def build(rows, capacity):
            child.stdin.write(json.dumps(dict(rows=rows, capacity=capacity)) + '\n')
            child.stdin.flush()
            layout = json.loads(child.stdout.readline())
            if layout is None:
                raise ValueError('Check row lengths, uint32 IDs and CPU fixture limits')
            return layout
        try:
            yield build
        finally:
            child.stdin.close()


def boundaries(layout):
    """Validate the local bridge output before allocating any score matrices."""
    def vector(key):
        x = np.asarray(layout[key])
        if x.ndim != 1 or x.dtype.kind not in 'iu' or not x.size or x.min() < 0 or x.max() > 0xffffffff:
            raise ValueError(key)
        return x.astype(np.int64)

    cuts, order, windows = map(vector, ('cuSeqlens', 'segmentToRow', 'windowSegments'))
    tokens, pos = map(vector, ('tokens', 'positionIds'))
    if (len(order) > 512 or len(tokens) > 16384 or len(cuts) != len(order)+1
            or cuts[0] or cuts[-1] != len(tokens) or np.any(np.diff(cuts) <= 0)
            or windows[0] or windows[-1] != len(order) or np.any(np.diff(windows) <= 0)
            or np.any(np.diff(cuts[windows]) > 256)
            or not np.array_equal(np.sort(order), np.arange(len(order)))
            or not np.array_equal(pos, np.arange(len(tokens))-np.repeat(cuts[:-1], np.diff(cuts)))):
        raise ValueError('Invalid segment, window, row mapping or position reset')
    return cuts, order, windows


def _attention(q, k, v, allowed):
    # Matrix multiplication computes the full square, even for masked entries.
    scores = (q @ k.swapaxes(-1, -2)) / np.sqrt(q.shape[-1])
    scores = np.where(allowed, scores, -np.inf)
    scores -= scores.max(axis=-1, keepdims=True)
    np.exp(scores, out=scores)
    scores /= scores.sum(axis=-1, keepdims=True)
    return scores @ v


def packed_attention(layout, q, k, v, *, mode='segments'):
    """Return independent outputs in source order and actual score matrix sizes.

    Supply Q/K/V in verified layout order. Use only planner output from one
    trusted batch. Shape checks cannot detect a wrongly permuted projection.
    """
    cuts, order, windows = boundaries(layout)
    if (mode not in ('segments', 'masked') or q.ndim != 3 or q.shape[0] != cuts[-1]
            or not 1 <= q.shape[1] <= 8 or not 1 <= q.shape[2] <= 64
            or any(x.shape != q.shape or x.dtype != np.float64 or not np.isfinite(x).all()
                   or np.max(np.abs(x)) > 1e6 for x in (q, k, v))):
        raise ValueError('Use bounded finite float64 projections and a supported mode')
    rows = [None] * len(order)
    cells = 0
    if mode == 'masked':
        for a, b in zip(windows[:-1], windows[1:]):
            start, end = cuts[a], cuts[b]
            n = end-start
            ids = np.repeat(np.arange(b-a), np.diff(cuts[a:b+1]))
            allowed = np.tri(n, dtype=bool) & (ids[:, None] == ids)
            y = _attention(*(x[start:end].swapaxes(0, 1) for x in (q, k, v)), allowed)
            for s in range(a, b):
                rows[order[s]] = y[:, cuts[s]-start:cuts[s+1]-start].swapaxes(0, 1).copy()
            cells += n*n
    else:
        # Equal lengths can share a batched matmul without any cross-row scores.
        lengths = np.diff(cuts)
        for n in np.unique(lengths):
            segments = np.flatnonzero(lengths == n)
            at = cuts[segments, None] + np.arange(n)
            y = _attention(*(x[at].swapaxes(1, 2) for x in (q, k, v)), np.tri(n, dtype=bool))
            for s, value in zip(segments, y):
                rows[order[s]] = value.swapaxes(0, 1).copy()
            cells += n*n*len(segments)
    return rows, int(cells*q.shape[1])
