# SPDX-License-Identifier: Apache-2.0
"""Optional search for integer lower-bound witnesses. Run with JSON on stdin.

    python3 -B find_bound.py < lengths.json > bound.json

Requires NumPy and SciPy. A separate checker must validate the output against
the actual workload. The floating-point solver is never the proof.
"""

import json
import sys
import time
from fractions import Fraction
from math import lcm

MAX_BYTES = 128 * 1024
MAX_CAPACITY = MAX_ROWS = 4096
MAX_WEIGHT = 1_000_000
MAX_ROUNDS, MAX_CUTS, SECONDS = 32, 32768, 30


def unique_object(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("duplicate JSON key")
    return dict(pairs)


def parse(raw):
    if len(raw) > MAX_BYTES:
        raise ValueError("input exceeds 128 KiB. Use compact JSON with lengths only")
    obj = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    if not isinstance(obj, dict) or set(obj) != {"lengths", "capacity"}:
        raise ValueError('expected {"capacity": 10, "lengths": [6, 4]}')
    c, rows = obj["capacity"], obj["lengths"]
    if type(c) is not int or not 1 <= c <= MAX_CAPACITY:
        raise ValueError("capacity must be an integer in 1..4096. Try the volume bound for larger windows")
    if not isinstance(rows, list) or len(rows) > MAX_ROWS:
        raise ValueError("lengths must be an array of at most 4096 entries. Use the volume bound for larger sets")
    if any(type(n) is not int or not 1 <= n <= c for n in rows):
        raise ValueError("every length must be an integer from 1 through capacity")
    return c, rows


def search(c, rows):
    import numpy as np
    from scipy.optimize import linprog
    from scipy.sparse import coo_matrix, diags, vstack

    # Search monotone weights with x[i]+x[c-i]=1. In this family each
    # superadditivity condition is a triple of weights summing to at most
    # one, indexed by a partition of c. Only sorted triples are needed.
    deadline = time.monotonic() + SECONDS
    counts = np.bincount(rows, minlength=c + 1)
    mono = diags([1., -1.], [0, 1], shape=(c, c + 1), format="csr")
    left = np.arange(c // 2 + 1)
    symmetry = coo_matrix((np.ones(2 * len(left)),
                           (np.tile(left, 2), np.r_[left, c - left])),
                          shape=(len(left), c + 1)).tocsr()
    cuts = []
    for _ in range(MAX_ROUNDS):
        matrix = mono
        if cuts:
            triples = coo_matrix((np.ones(3 * len(cuts)),
                                  (np.repeat(np.arange(len(cuts)), 3),
                                   np.asarray(cuts).ravel())),
                                 shape=(len(cuts), c + 1)).tocsr()
            matrix = vstack([mono, triples], format="csr")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        result = linprog(-counts, matrix, np.r_[np.zeros(c), np.ones(len(cuts))],
                         symmetry, np.ones(len(left)),
                         bounds=[(0, 0)] + [(0, 1)] * c, method="highs-ds",
                         options={"time_limit": remaining, "maxiter": 25000})
        if not result.success or not np.isfinite(result.x).all():
            raise ValueError("LP did not finish reliably. Use the volume bound or try a smaller capacity")
        x = result.x
        before = len(cuts)
        for i in range(1, c // 3 + 1):
            end = (c - i) // 2 + 1
            excess = x[i] + x[i:end] - x[2 * i:i + end]
            if excess.max() <= 1e-7:
                continue
            for pos in np.argpartition(-excess, min(2, len(excess) - 1))[:3]:
                if excess[pos] > 1e-7:
                    j = i + int(pos)
                    if len(cuts) >= MAX_CUTS:
                        raise ValueError("cut budget exhausted. Use the volume bound or try a smaller capacity")
                    cuts.append((i, j, c - i - j))
        if before == len(cuts):
            return x
    raise ValueError("search budget exhausted. Use the volume bound or try a smaller capacity")


def certificate(c, rows, solution):
    import numpy as np

    # Prefer a small common denominator. With a large denominator use a
    # fixed scale and repair rounding by exact max-plus closure. Each entry
    # is at most c * MAX_WEIGHT during repair, well inside signed int64.
    scale = 1
    for x in solution:
        scale = lcm(scale, Fraction(float(x)).limit_denominator(10000).denominator)
        if scale > MAX_WEIGHT:
            scale = MAX_WEIGHT // 2
            break
    w = np.rint(np.clip(solution, 0, 1) * scale).astype(np.int64)
    w[0] = 0
    for n in range(2, c + 1):
        w[n] = max(w[n], (w[1:n] + w[n - 1:0:-1]).max())
    if not 1 <= w[c] <= MAX_WEIGHT:
        raise ValueError("weight range exceeded during rounding. Use the volume bound")
    # A better ratio is always available from ordinary lengths if this
    # candidate loses too much precision.
    if sum(int(w[n]) for n in rows) * c < sum(rows) * int(w[c]):
        w = np.arange(c + 1, dtype=np.int64)
    if w[0] != 0 or (w[1:] < w[:-1]).any():
        raise ValueError("integer monotonicity check failed")
    for i in range(1, c // 2 + 1):
        if (w[i] + w[i:c - i + 1] > w[2 * i:]).any():
            raise ValueError("integer superadditivity check failed")
    steps = [[i, int(w[i])] for i in range(c + 1) if i == 0 or w[i] != w[i - 1]]
    return {"capacity": c, "steps": steps}


def main():
    try:
        c, rows = parse(sys.stdin.buffer.read(MAX_BYTES + 1))
        result = certificate(c, rows, search(c, rows))
    except ImportError:
        print("find_bound requires NumPy and SciPy with HiGHS support", file=sys.stderr)
        return 2
    except (ValueError, RecursionError, RuntimeError, OverflowError) as error:
        print(f"find_bound failed: {error}", file=sys.stderr)
        return 2
    print(json.dumps(result, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
