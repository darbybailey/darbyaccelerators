# SPDX-License-Identifier: Apache-2.0
"""Run with python3 -B -m unittest find_bound_test."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

import find_bound as finder


def fixture():
    # Reproduce compute.mjs independently, including its earlier prompt draws.
    state = 31
    for _ in range(112 * (8 + 96) + 2 * 16 * 96):
        state = (1664525 * state + 1013904223) % (2 ** 32)
    rows = []
    for _ in range(4096):
        state = (1664525 * state + 1013904223) % (2 ** 32)
        rows.append(16 + (state >> 4) % 2017)
    return rows


def run_cli(raw):
    return subprocess.run([sys.executable, "-B", str(Path(finder.__file__))],
                          input=raw, capture_output=True, timeout=60)


class BoundTest(unittest.TestCase):
    def check(self, c, rows, output):
        self.assertEqual(set(output), {"capacity", "steps"})
        self.assertEqual(output["capacity"], c)
        steps = output["steps"]
        self.assertEqual(steps[0], [0, 0])
        self.assertTrue(0 < steps[-1][1] <= 1_000_000)
        self.assertTrue(all(type(n) is int for pair in steps for n in pair))
        for (a, b), (d, e) in zip(steps, steps[1:]):
            self.assertTrue(a < d <= c and b < e)

        def weight(n):
            return max(v for start, v in steps if start <= n)

        # Independently check every feasible threshold pair. Monotonicity
        # extends the inequalities to the interiors of the steps.
        for i, x in steps:
            for j, y in steps:
                if i + j <= c:
                    self.assertLessEqual(x + y, weight(i + j))
        total = sum(map(weight, rows))
        self.assertGreaterEqual(total * c, sum(rows) * weight(c))
        return (total + weight(c) - 1) // weight(c)

    def test_compute_workload(self):
        rows = fixture()
        data = json.dumps(rows, separators=(",", ":")).encode()
        self.assertEqual(hashlib.sha256(data).hexdigest(),
                         "2ffb7f19b08e216d4d2fe2c0a092d9f74c1cb77f944472fd0c2d89719b4309e6")
        result = run_cli(json.dumps({"capacity": 2048, "lengths": rows}).encode())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.check(2048, rows, json.loads(result.stdout)), 2046)

    def test_small_instances(self):
        for c, rows, expected in [(1, [], 0), (1, [1], 1), (2, [1] * 3, 2),
                                  (5, [3] * 7, 7), (10, [6, 5, 3, 2, 2, 2], 2),
                                  (11, [11, 2, 9, 6, 5], 3), (13, [7] * 4096, 4096)]:
            with self.subTest(c=c, rows=len(rows)):
                output = finder.certificate(c, rows, finder.search(c, rows))
                self.assertEqual(self.check(c, rows, output), expected)

    def test_invalid_inputs(self):
        for raw in (b"", b"\xff", b"null", b"{}", b"[]", b"{" * 500,
                    b'{"capacity":1,"capacity":2,"lengths":[]}',
                    b'{"capacity":1,"lengths":[],"extra":2}',
                    b" " * (finder.MAX_BYTES + 1)):
            with self.assertRaises(ValueError):
                finder.parse(raw)
        for c, rows in [(True, []), (0, []), (4097, []), (2, ["1"]), (2, [1.0]),
                        (2, [0]), (2, [-1]), (2, [3]), (2, [True]), (2, [1] * 4097),
                        (2, [None]), (2, [float("nan")]), (2, "1")]:
            with self.assertRaises(ValueError):
                finder.parse(json.dumps({"capacity": c, "lengths": rows}).encode())
        result = run_cli(b'{"capacity":10,"lengths":[11]}')
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, b"")
        self.assertIn(b"length", result.stderr)

    def test_search_budget(self):
        with patch.object(finder, "MAX_ROUNDS", 0):
            with self.assertRaisesRegex(ValueError, "budget"):
                finder.search(8, [3, 5])


if __name__ == "__main__":
    unittest.main()
