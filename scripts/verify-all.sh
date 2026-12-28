#!/usr/bin/env bash
# Runs every verification gate of the repository and prints one GATE line per gate.
#
#   bash scripts/verify-all.sh
#
# Needs: node, pnpm (dependencies installed), python3, z3, and Lean's `lake` on PATH.
# The negative controls (a planted `sorry`, a mutated source declaration, a mutated pin) run on
# scratch copies, so the working tree is never modified.
set -uo pipefail
cd "$(dirname "$0")/.."

fail=0
step() { printf '\n##### %s\n' "$1"; }
gate() { if [ "$1" -eq 0 ]; then echo "GATE PASS: $2"; else echo "GATE FAIL: $2 (exit $1)"; fail=1; fi; }
must_fail() { if [ "$1" -ne 0 ]; then echo "GATE PASS: $2 (exit $1)"; else echo "GATE FAIL: $2 was accepted"; fail=1; fi; }
plain() { sed 's/\x1b\[[0-9;]*m//g'; }
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

step "toolchain"
node --version; pnpm --version; lean --version; z3 --version; python3 --version

step "typecheck, module graph, lint"
pnpm check >"$scratch/check.log" 2>&1; gate $? "pnpm check"
pnpm circular >"$scratch/circular.log" 2>&1; gate $? "pnpm circular"
pnpm lint >"$scratch/lint.log" 2>&1; gate $? "pnpm lint"; tail -3 "$scratch/lint.log"

step "tests with 100% coverage"
pnpm test >"$scratch/test.log" 2>&1; gate $? "pnpm test"
plain <"$scratch/test.log" | grep -E "Test Files|Tests  |All files" | tail -4

step "fuzz: 1,500 cases per property"
pnpm test:fuzz >"$scratch/fuzz.log" 2>&1; gate $? "pnpm test:fuzz"
plain <"$scratch/fuzz.log" | grep -E "Test Files|Tests  " | tail -3

step "Lean hygiene"
python3 scripts/check-lean-hygiene.py; gate $? "lean hygiene"
python3 scripts/check-lean-hygiene.py --stats
python3 scripts/check-lean-hygiene.py --self-test; gate $? "lean hygiene self-test"

step "Lean proofs, axiom audit, oracle"
(cd formal && lake build >"$scratch/lake.log" 2>&1); gate $? "lake build"
tail -1 "$scratch/lake.log"
echo "lake warnings: $(grep -c 'warning' "$scratch/lake.log")"
gate "$(grep -c 'warning' "$scratch/lake.log")" "lake build has no warnings"

step "negative control: #audit_proof rejects a planted sorry"
mkdir -p "$scratch/formal" && tar -C formal --exclude=.lake -cf - . | tar -C "$scratch/formal" -xf -
python3 - "$scratch/formal/CodeStorageFormal/Audit.lean" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
text = path.read_text()
text = text.replace("namespace CodeStorageFormal\n", "namespace CodeStorageFormal\n\ntheorem planted_unsound : (1 : Nat) = 2 := sorry\n", 1)
text = text.replace("#audit_proof\n", "#audit_proof\n  planted_unsound\n", 1)
path.write_text(text)
PY
(cd "$scratch/formal" && lake build >"$scratch/planted.log" 2>&1); must_fail $? "a planted sorry fails the build"
# Any broken build exits nonzero; only the audit's own message shows that the audit did the rejecting.
grep -m1 "non-standard axiom" "$scratch/planted.log"; gate $? "#audit_proof rejects the planted theorem"

step "Lean <-> TypeScript differential oracle"
node tools/lean-differential.ts --cases 2000; gate $? "differential, fixed seed"
node tools/lean-differential.ts --cases 5000 --seed 987654321 | tail -2; gate "${PIPESTATUS[0]}" "differential, second seed"

step "SMT suite"
python3 verify/smt/run_smt_suite.py; gate $? "smt suite"
python3 verify/smt/run_smt_suite.py --stats
python3 verify/smt/run_smt_suite.py --self-test; gate $? "smt drift guard self-test"

step "negative control: a mutated source declaration and a mutated pin fail --check-pins"
mkdir -p "$scratch/tree/verify" && cp -R src "$scratch/tree/src" && cp -R verify/smt "$scratch/tree/verify/smt"
python3 - "$scratch/tree/src/internal/bounded.ts" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
text = path.read_text()
old = "if (header === undefined || (header > 0 && header < 4)) {"
assert old in text
path.write_text(text.replace(old, "if (header === undefined || (header > 0 && header < 3)) {"))
PY
python3 "$scratch/tree/verify/smt/run_smt_suite.py" --check-pins; must_fail $? "readPackets with one changed bound fails --check-pins"
cp src/internal/bounded.ts "$scratch/tree/src/internal/bounded.ts"
python3 "$scratch/tree/verify/smt/run_smt_suite.py" --check-pins >/dev/null; gate $? "the scratch copy is clean again"
python3 - "$scratch/tree/verify/smt/model_pins.json" <<'PY'
import json, pathlib, sys
path = pathlib.Path(sys.argv[1])
pins = json.loads(path.read_text())
pins[sorted(pins)[0]] = "0" * 16
path.write_text(json.dumps(pins, indent=2) + "\n")
PY
python3 "$scratch/tree/verify/smt/run_smt_suite.py" --check-pins; must_fail $? "one changed pin fails --check-pins"

step "safety audit"
python3 scripts/check-safety-audit.py --stats; gate $? "safety audit, 0 drift"
python3 scripts/check-safety-audit.py --self-test; gate $? "safety audit self-test"

step "benchmarks behind the parity gate"
pnpm bench; gate $? "pnpm bench"
pnpm bench -- --smoke >"$scratch/smoke.log" 2>&1; gate $? "pnpm bench --smoke"

step "build and packed consumer"
pnpm build >"$scratch/build.log" 2>&1; gate $? "pnpm build"
node tools/packed-consumer.mjs >"$scratch/packed.log" 2>&1; gate $? "packed consumer"

step "summary"
if [ "$fail" -eq 0 ]; then echo "ALL GATES PASS"; else echo "SOME GATES FAILED"; fi
exit "$fail"
