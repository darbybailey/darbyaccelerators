# SPDX-License-Identifier: Apache-2.0
"""Timed synthetic CPU replay. No training data, model downloads or services."""
from hashlib import sha256
import json
import platform
from statistics import median
import subprocess
from time import perf_counter_ns

import numpy as np
from packed_attention import _attention, packed_attention, planner


def projections(tokens, positions):
    # A fixed position-sensitive input for two heads, eight channels each.
    x = np.asarray(tokens, dtype=np.float64) + np.asarray(positions)*.17
    z = x[..., None, None] / np.arange(1, 17).reshape(2, 8)
    return np.sin(z), np.cos(z), np.sin(z*.7)


def baseline(rows, batch):
    """Single rows or sorted, right-padded groups. Future padding is invisible."""
    order = sorted(range(len(rows)), key=lambda i: -len(rows[i])) if batch > 1 else range(len(rows))
    out = [None]*len(rows)
    cells = 0
    for j in range(0, len(rows), batch):
        ids = order[j:j+batch]
        n = len(rows[ids[0]])
        padded = np.zeros((len(ids), n), dtype=np.uint32)
        for i, idx in enumerate(ids):
            padded[i, :len(rows[idx])] = rows[idx]
        args = projections(padded, np.arange(n))
        y = _attention(*(x.swapaxes(1, 2) for x in args), np.tri(n, dtype=bool))
        for idx, value in zip(ids, y):
            out[idx] = value[:, :len(rows[idx])].swapaxes(0, 1).copy()
        cells += len(ids)*n*n*2
    return out, cells


def measure(build, lengths):
    rng = np.random.default_rng(719)
    rows = [rng.integers(0, 60000, size=n).tolist() for n in lengths]
    expected, _ = baseline(rows, 1)
    names = ('isolated', 'sorted16', 'masked', 'segments')
    results = {name:dict(ms=[], layoutMs=[], maxError=0.) for name in names}
    for trial in range(-2, 8):
        for offset in range(4):
            name = names[(trial+offset) % 4]
            r = results[name]
            start = perf_counter_ns()
            if name in ('isolated', 'sorted16'):
                out, cells = baseline(rows, 1 if name == 'isolated' else 16)
            else:
                layout = build(rows, 128)
                built = perf_counter_ns()
                args = projections(layout['tokens'], layout['positionIds'])
                out, cells = packed_attention(layout, *args, mode=name)
                if trial >= 0:
                    r['layoutMs'].append(round((built-start)/1e6, 4))
            elapsed = perf_counter_ns()-start
            if trial >= 0:
                r['ms'].append(round(elapsed/1e6, 4))
            r['scoreCells'] = cells
            for actual, ref in zip(out, expected, strict=True):
                error = float(np.max(np.abs(actual-ref)))
                if not error <= 1e-11:
                    raise ValueError('Isolation check failed')
                r['maxError'] = max(error, r['maxError'])
    for r in results.values():
        r['medianMs'] = round(median(r['ms']), 3)
        if r['layoutMs']:
            r['medianLayoutMs'] = round(median(r['layoutMs']), 3)
    return dict(rows=len(rows), tokens=sum(lengths), windows=len(layout['windowSegments'])-1,
                inputSha256=sha256(json.dumps(rows).encode()).hexdigest(),
                referenceSha256=sha256(np.concatenate(expected).tobytes()).hexdigest(), results=results)


if __name__ == '__main__':
    with planner() as build:
        cases = {'short': [8, 16, 24, 32]*48, 'varied': [1+(i*37)%127 for i in range(128)],
                 'full': [128]*48}
        print(json.dumps(dict(numpy=np.__version__, python=platform.python_version(),
                              node=subprocess.check_output(['node', '-v'], text=True).strip(),
                              arch=platform.machine(), warmups=2, samples=8,
                              cases={k:measure(build, sizes) for k, sizes in cases.items()}), indent=2))
