#!/usr/bin/env bash
# After scripts/maintenance/rename-to-gt3.py has run and its result is committed: regenerate
# everything that depends on names or on hashes of named text, prove that no simulated result
# moved, and commit each step. Run from the repo root:
#
#   scripts/maintenance/gt3-regenerate.sh [base]      base: the pre-rename revision (default build/v1)
#
# The proof is taken first: the reference car's time trials and a race, from the WASM build of
# the base (in a temporary worktree under .tmp/gt3/base) and of this tree. Nothing is re-pinned
# unless the two agree. Deleted with rename-to-gt3.py after its last use.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
# shellcheck disable=SC1091
source scripts/env.sh
BASE="${1:-build/v1}"
OUT=.tmp/gt3
mkdir -p "$OUT"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"
M=scripts/maintenance

say() { printf '\n==> %s\n' "$*"; }
commit() {
  git add -A
  if git diff --cached --quiet; then
    echo "(nothing to commit: $1)"
  else
    git commit -q -m "$1" && git log --oneline -1
  fi
}

if [ -n "$(git status --porcelain)" ]; then
  echo "commit the rename first: the working tree is not clean" >&2
  exit 1
fi
python3 $M/rename-to-gt3.py --check >"$OUT/check.log" || {
  tail -40 "$OUT/check.log"
  echo "rename-to-gt3.py --check is not clean; see $OUT/check.log" >&2
  exit 1
}

say "proof, before: WASM build of $BASE"
rm -rf "$OUT/base"
git worktree prune
git worktree add --detach "$OUT/base" "$BASE" >/dev/null
(cd "$OUT/base" && scripts/build-wasm.sh >"$ROOT/$OUT/base-wasm.log" 2>&1)
(cd "$OUT/base" && pnpm install --frozen-lockfile --prefer-offline >"$ROOT/$OUT/base-install.log" 2>&1 &&
  pnpm --filter ./packages/shared run build >"$ROOT/$OUT/base-build.log" 2>&1 &&
  pnpm --filter ./packages/baselines run build >>"$ROOT/$OUT/base-build.log" 2>&1)
(cd "$OUT/base" && node "$ROOT/$M/gt3-proof.mjs" >"$ROOT/$OUT/proof-before.json" 2>"$ROOT/$OUT/proof-before-hashes.json")
git worktree remove --force "$OUT/base"

say "install, codegen, format"
pnpm install --prefer-offline >"$OUT/install.log" 2>&1
pnpm codegen >"$OUT/codegen.log" 2>&1
pnpm format >"$OUT/format.log" 2>&1
cargo fmt --all
commit "Regenerate the lockfile and the generated types, and format, under the GT3 names"

say "build"
scripts/build-wasm.sh >"$OUT/wasm.log" 2>&1
pnpm build >"$OUT/build.log" 2>&1

say "proof, after"
node $M/gt3-proof.mjs >"$OUT/proof-after.json" 2>"$OUT/proof-after-hashes.json"
python3 - "$OUT" <<'PY'
import json, sys
out = sys.argv[1]
a = json.load(open(f'{out}/proof-before.json'))
b = json.load(open(f'{out}/proof-after.json'))
print('ruleset', a.pop('ruleset'), '->', b.pop('ruleset'))
print('best known time before', a.pop('best_known_s', None), '(checked again after the rehash)')
b.pop('best_known_s', None)
if 'kit_car' in b:
    print('  kit car:', b['kit_car']['total_s'], 's')
for t, v in b['trials'].items():
    print(f"  {t}: laps {v['laps']} total {v['total_time_s']} s, telemetry {v['telemetry_digest'][:12]}, replay {v['replay_digest'][:12]}")
print('  race:', [(r['car_id'], r['position'], r.get('total_time_s')) for r in b['race']['classification']])
if a != b:
    sys.exit('PROOF FAILED: the simulated results differ; nothing was re-pinned')
print('proof: identical before and after')
PY

say "smoke and envelope pins"
for _ in 1 2 3 4 5 6 7 8; do
  if out=$(node crates/sim-wasm/smoke.mjs 2>&1); then break; fi
  act=$(echo "$out" | grep -oE "actual: '[0-9a-f]{64}'" | head -1 | grep -oE "[0-9a-f]{64}" || true)
  exp=$(echo "$out" | grep -oE "expected: '[0-9a-f]{64}'" | head -1 | grep -oE "[0-9a-f]{64}" || true)
  if [ -z "$act" ] || [ -z "$exp" ]; then
    echo "$out" | head -40
    echo "smoke test failed for a reason other than a pinned hash" >&2
    exit 1
  fi
  echo "  $exp -> $act"
  sed -i '' "s/$exp/$act/g" crates/sim-wasm/smoke.mjs crates/sim-wasm/tests/envelope.rs
done
node crates/sim-wasm/smoke.mjs >/dev/null
cargo test --release -p sim-wasm --test envelope >"$OUT/envelope.log" 2>&1
commit "Re-pin the smoke and envelope hashes under the GT3 names"

say "golden replays"
(cd tests && GT3_UPDATE_GOLDEN=1 pnpm exec vitest run --config vitest.config.ts golden/ >"$ROOT/$OUT/golden.log" 2>&1)
pnpm exec prettier --write tests/golden/*.json >/dev/null
(cd tests && pnpm exec vitest run --config vitest.config.ts golden/ >>"$ROOT/$OUT/golden.log" 2>&1)
commit "Re-record the golden replay hashes under the GT3 names"

say "noise floors"
node packages/cli/dist/bin.js inspect noise-floor >"$OUT/noise.log" 2>&1
pnpm exec prettier --write packages/server/audit/noise-floor.json >/dev/null
commit "Measure the noise floors again under the GT3 names"

say "balance data, best known time, entries, report"
node $M/gt3-rehash.mjs "$BASE"
pnpm --filter @gt3/baselines entries >"$OUT/entries.log" 2>&1
pnpm --filter @gt3/baselines report >"$OUT/report.log" 2>&1
pnpm exec prettier --write packages/baselines/entries/*.json packages/baselines/data/*.json >/dev/null
pnpm codegen >>"$OUT/codegen.log" 2>&1  # the schema examples may quote the hash
pnpm --filter @gt3/baselines run build >>"$OUT/build.log" 2>&1
node $M/gt3-proof.mjs >"$OUT/proof-final.json" 2>/dev/null
python3 - "$OUT" <<'PY'
import json, sys
out = sys.argv[1]
a = json.load(open(f'{out}/proof-before.json'))
b = json.load(open(f'{out}/proof-final.json'))
a.pop('ruleset'); b.pop('ruleset')
print('best known time:', a.get('best_known_s'), '->', b.get('best_known_s'))
if a != b:
    sys.exit('PROOF FAILED after the rehash: the best known time or another number differs')
print('proof with the best known time: identical before and after')
PY
commit "Record the renamed ruleset's hash in the balance data and the best known time

Both were computed for paddock-gt-v1, whose content put through the rename
script is exactly gt3-v1, so the hash they record moves with the rename.
The entries and the balance report are regenerated from them."

say "fixtures and the showcase bundle"
pnpm fixtures >"$OUT/fixtures.log" 2>&1
pnpm --filter @gt3/shared run fixtures:teams >"$OUT/fixtures-teams.log" 2>&1
python3 $M/gt3-fixture-diff.py HEAD
commit "Regenerate the fixtures and the showcase bundle under the GT3 names"

say "done; the rename script once more"
python3 $M/rename-to-gt3.py | tail -1
python3 $M/rename-to-gt3.py --check | tail -1
echo "Next: ./check.sh"
