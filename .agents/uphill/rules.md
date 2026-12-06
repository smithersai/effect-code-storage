# Rules

Uphill writes these rules from each metric's `description`. Write code that meets them. `uphill` scores each metric against its target, and `uphill --compare HEAD --compact` lists what a change made worse.

## Formal Verification

Machine-checked Lean 4 proofs and source-pinned SMT-LIB2 proofs of the package's security and protocol invariants.

- Never commit `sorry`, `admit`, `axiom` or `native_decide` in formal/**/*.lean, and list every public theorem in `#audit_proof` (formal/CodeStorageFormal/Audit.lean).
- Prove more Lean 4 theorems in formal/CodeStorageFormal/ about production invariants (framing, bounds, confinement, status gates). At least 120.
- Keep the Lean library split into one module per production concern under formal/CodeStorageFormal/. At least 10.
- Add SMT-LIB2 theorems to verify/smt/run_smt_suite.py for arithmetic bounds and state-machine steps of production code. At least 24.
- Pin every production declaration a proof models in verify/smt/model_pins.json so a source change fails CI until the model is reviewed. At least 24.
- Keep verify/smt/model_pins.json and verify/smt/proofs/ in step with src/; re-review a model, then run `--update-pins` or `--emit`.

## Safety Audit

Zero-drift audit of every trust-boundary operation in src/ (SAFETY.md), and the package's runtime portability rules.

- Keep SAFETY.md exact; a new request, credential read, decode or allocation in src/ needs a registry entry with its proof tiers and argument.
- Back more audited scopes in SAFETY.md with an [FV] Lean or SMT proof instead of tests alone. At least 75.
- Never import a `node:` module in src/**/*.ts.
- Never declare module-level `let` or `var` in src/**/*.ts; state lives in an effect's scope.

## Tests & Fuzzing

Coverage thresholds, fuzz properties, and test weight relative to the source.

- Add adversarial and model-based fuzz properties in test/*.fuzz.test.ts for each invariant a proof states. At least 24.
- Keep tests heavier than the source they cover. At least 2.
- Keep the 100% coverage thresholds on src/ in vitest.config.ts.
- Never commit `.skip`, `.only` or `.todo` in test/**/*.test.ts.

## Footprint

Source file size, to keep each module auditable.

- Keep each src/**/*.ts file small enough to audit in one sitting; split a module that keeps growing. At most 1200.

## Documentation

Link integrity of the README, the safety audit and docs/.

- Fix broken relative links in README.md, SAFETY.md, AGENTS.md, CHANGELOG.md and docs/**/*.md.
