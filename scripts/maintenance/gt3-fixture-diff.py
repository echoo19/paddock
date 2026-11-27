#!/usr/bin/env python3
"""Checks that regenerated files differ from a revision only in hashes and the ids made from them.

  python3 scripts/maintenance/gt3-fixture-diff.py [revision]     (default HEAD)

Compares every changed, added or deleted file in the working tree with the revision, with each
64-digit hash, each content-derived id (tcr_, ins_ and a 12-digit short hash) replaced by a
placeholder. A JSON object whose keys are such ids may come back in another order; its values are
then compared as a set. Added and deleted files (replays are named by hash) are compared as a set. Exit 1 if
anything else differs, with the first difference of each file. Deleted with rename-to-gt3.py.
"""
import json
import os
import re
import subprocess
import sys

rev = sys.argv[1] if len(sys.argv) > 1 else 'HEAD'


def canon(t):
    t = re.sub(r'[0-9a-f]{64}', 'H', t)
    t = re.sub(r'\b(tcr|ins)_[0-9a-f]{24}\b', r'\1_X', t)
    t = re.sub(r'\b[0-9a-f]{12}\b', 'h', t)
    return t


def at_rev(p):
    return subprocess.run(['git', 'show', f'{rev}:{p}'], capture_output=True, text=True).stdout


status = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=all'],
                        capture_output=True, text=True, check=True).stdout.splitlines()
modified = [l[3:] for l in status if l[:2].strip() == 'M']
deleted = [l[3:] for l in status if l[:2].strip() == 'D']
added = [l[3:] for l in status if l.startswith('??')]
bad = 0
def unordered(text):
    # A JSON object keyed by content-derived ids is written in key order, and the keys move with
    # the hashes; compare its values as a set.
    try:
        v = json.loads(text)
    except ValueError:
        return None
    if not isinstance(v, dict):
        return None
    return sorted(canon(json.dumps(x, sort_keys=True)) for x in v.values())


reordered = 0
for p in modified:
    a, b = canon(at_rev(p)), canon(open(p, encoding='utf-8').read())
    if a != b and unordered(at_rev(p)) is not None and unordered(at_rev(p)) == unordered(open(p, encoding='utf-8').read()):
        reordered += 1
        print(f'reordered {p}: the same values under keys that are hashes')
    elif a != b:
        bad += 1
        n = min(len(a), len(b))
        i = next((k for k in range(n) if a[k] != b[k]), n)
        print(f'DIFFERS {p}\n  was {a[max(0, i - 90):i + 90]!r}\n  now {b[max(0, i - 90):i + 90]!r}')
olds = sorted(canon(at_rev(p)) for p in deleted)
news = sorted(canon(open(p, encoding='utf-8').read()) for p in added)
if olds != news:
    bad += 1
    print(f'DIFFERS the {len(deleted)} deleted and {len(added)} added files are not the same set apart from hashes')
print(f'{len(modified)} changed ({reordered} only reordered), {len(deleted)} deleted, {len(added)} added; '
      f'{"identical apart from hashes and the ids made from them" if not bad else f"{bad} differ"}')
sys.exit(1 if bad else 0)
