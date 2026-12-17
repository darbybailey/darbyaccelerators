# SPDX-License-Identifier: Apache-2.0
"""Run python -m unittest packed_attention_test from this directory."""
import unittest

import numpy as np

from measure_packed import baseline, projections
from packed_attention import packed_attention, planner


def independent(q, k, v):
    # A per-query oracle, with no packed mask or batched matrix multiplication.
    out = np.empty_like(v)
    for i in range(len(q)):
        for h in range(q.shape[1]):
            logits = (k[:i+1, h] * q[i, h]).sum(axis=1) / np.sqrt(q.shape[-1])
            weights = np.exp(logits-logits.max())
            out[i, h] = np.average(v[:i+1, h], axis=0, weights=weights)
    return out


class IsolationTests(unittest.TestCase):
    def test_spill_singletons_and_reordering(self):
        rng = np.random.default_rng(817)
        with planner() as build:
            for count in range(1, 22):
                rows = [rng.integers(0, 600, size=rng.integers(1, 16)).tolist() for _ in range(count)]
                rows[0] = [0xffffffff]
                layout = build(rows, 16)
                args = projections(layout['tokens'], layout['positionIds'])
                expected = [independent(*projections(row, np.arange(len(row)))) for row in rows]
                for out, _ in (baseline(rows, 1), baseline(rows, 16),
                               packed_attention(layout, *args),
                               packed_attention(layout, *args, mode='masked')):
                    for y, ref in zip(out, expected, strict=True):
                        np.testing.assert_allclose(y, ref, atol=1e-12, rtol=0)

    def test_window_only_control_leaks(self):
        with planner() as build:
            layout = build([[1, 2, 3], [4, 5], [6, 7], [8]], 5)
        self.assertEqual(layout['windowSegments'], [0, 2, 4])
        q, k, v = projections(layout['tokens'], layout['positionIds'])
        changed = v.copy()
        changed[2] += 100
        # Keep positions reset but deliberately omit the segment mask in this test only.
        leak = independent(q[:5], k[:5], changed[:5])-independent(q[:5], k[:5], v[:5])
        self.assertGreater(np.max(np.abs(leak[3:])), 1.)
        for mode, cells in [('masked', 68), ('segments', 36)]:
            before, n = packed_attention(layout, q, k, v, mode=mode)
            after, _ = packed_attention(layout, q, k, changed, mode=mode)
            self.assertEqual(n, cells)
            self.assertGreater(np.max(np.abs(before[0]-after[0])), 1.)
            np.testing.assert_array_equal(before[0][:2], after[0][:2])
            for a, b in zip(before[1:], after[1:]):
                np.testing.assert_array_equal(a, b)

    def test_bad_layout_and_projection_rejected(self):
        with planner() as build:
            for rows in [[[]], [[1, 2, 3]], [[-1]], [[0]]*513]:
                with self.assertRaises(ValueError):
                    build(rows, 2)
            layout = build([[1, 2], [3]], 3)
        args = projections(layout['tokens'], layout['positionIds'])
        for key, bad in [('cuSeqlens', [0, 1, 3]), ('positionIds', [0, 1, 2]),
                         ('windowSegments', [0, 3]), ('segmentToRow', [1, 1])]:
            with self.assertRaises(ValueError):
                packed_attention({**layout, key:bad}, *args)
        for bad in [args[0][:-1], args[0].astype(np.float32), args[0]*np.nan]:
            with self.assertRaises(ValueError):
                packed_attention(layout, bad, *args[1:])
