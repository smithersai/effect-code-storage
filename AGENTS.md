# AGENTS.md — `@smthrs/effect-code-storage`

Guidance for contributors and autonomous coding agents working in `smithersai/effect-code-storage`.

## Version Control

- Use **Jujutsu (`jj`)** exclusively — never invoke `git` directly.
- Start new work from `main@origin` in an isolated workspace; verify all checks before pushing to `main`.

## Architecture & Module Map

- `src/index.ts` — public barrel (`CodeStorage`, `GitRemote`, `GitProxy`).
- `src/CodeStorage.ts` — Effect v4 service client for Code Storage HTTP API (per-request ES256 JWTs, typed `CodeStorageError`, bounded reads, OpenTelemetry spans & metrics, default and `+ephemeral` ref namespaces).
- `src/GitRemote.ts` — smart HTTP git `head` and protocol-v2 `ls-refs` branch resolution without Node built-ins.
- `src/GitProxy.ts` — read-only smart HTTP proxy (`uploadPack`, `classify`), with optional single-branch confinement (`validBranch`, synthetic protocol-v0 advertisement, `have`-stripping negotiation).
- `src/internal/` — `bounded.ts` (byte-capped stream & pkt-line readers), `redirects.ts` (redirect refusal), `scopedGit.ts` (`packet`, `validBranch`, `negotiation`), `token.ts` (WebCrypto ES256 JWT signing).
- `formal/` — Lean 4.35.0 library `CodeStorageFormal`, one module per production concern (`Utf16`, `Split`, `Branch`, `Repo`, `Negotiation`, `PktLine`, `Bounded`, `Client`, `Witness`), plus `Audit.lean` (`#audit_proof`: every public theorem depends on standard axioms only) and `Oracle.lean` (the executable differential oracle, `lake exe oracle`). 0 `sorry`, 0 custom axioms, 0 `native_decide`.
- `verify/smt/` — `run_smt_suite.py` renders and solves the SMT-LIB2 theorems in `proofs/` (each with a vacuity and a sensitivity query) with Z3, and checks `model_pins.json`, which hashes the source text of every production declaration a proof or Lean model reads.
- `SAFETY.md` — the safety audit: every trust-boundary operation in `src/`, grouped by `(file, scope)`, with its proof tiers (`[FV]`, `[FUZZ]`, `[TEST]`, `[ARG]`). `scripts/check-safety-audit.py` fails CI on any drift between it and `src/`.
- `scripts/check-lean-hygiene.py` — no escape hatches in `formal/`, and every public theorem listed in `#audit_proof`.
- `tools/lean-differential.ts` — Lean <-> TypeScript differential fuzzer over 7 targets.
- `bench/run.ts` — reproducible microbenchmark harness: a 0-tolerance parity gate, then the first timed call and interleaved warm samples (p50/p95/p99/IQR, ops/sec, MB/s).
- `test/` — Vitest unit, browser-bundle, and fuzz suites (`*.fuzz.test.ts`): adversarial, and model-based (`ModelBased.fuzz.test.ts` checks on the production code the properties the proofs state).
- `skills/effect-code-storage/SKILL.md` — the user-facing agent skill (install by packed tarball, entry point, offline example). `examples/offline-head.ts` — the offline, read-only example it embeds. `test/Skill.test.ts` fails when the skill, the README install path, the example or its output drift apart.
- `.agents/uphill/` — Uphill metrics (`uphill.yaml`, `metrics/quality.mjs`), accepted baselines and targets (`uphill.baseline.yaml`), and the rules they imply (`rules.md`).

## Hard Engineering Invariants

1. **Zero Node built-ins in `src/`** — the package runs in browsers, Workers, Node, and Bun (`test/BrowserBundle.test.ts` enforces this).
2. **100% test coverage on `src/`** — Vitest enforces 100% branches, functions, lines, and statements (`vitest.config.ts`). Keep benchmarks under `bench/` so they do not dilute source coverage.
3. **Security & telemetry hygiene** (also enforced by `PACKAGE.ts` `SecurityReview` targets):
   - Signing keys and signed JWTs never reach logs, spans, metrics, or errors; tokens travel strictly in `Authorization` headers.
   - Tokens are single-repo, least-scope, and capped at ≤ 1 hour (5 minutes default).
   - Free-text provider error messages are never copied into `CodeStorageError` or `GitRemoteError`.
   - Every buffered body read is bounded; redirects are never followed with credentials.
4. **Zero drift between the source and its proofs**:
   - A change to a declaration pinned in `verify/smt/model_pins.json` fails `pnpm verify:smt`. Re-read every SMT theorem and Lean model that names it against the new code, then run `python3 verify/smt/run_smt_suite.py --update-pins`. Never re-pin without that review.
   - A change that adds, removes or moves a trust-boundary operation in `src/` fails `pnpm verify:safety`. Update the entry's signature and its `[ARG]` in `SAFETY.md`, and the stats comment and summary table.
   - A new public Lean theorem must be added to `#audit_proof` in `formal/CodeStorageFormal/Audit.lean`.
   - Every number in `README.md` and `SAFETY.md` comes from a real run of the command beside it.
5. **Effect v4 + Viblang + ESLint invariants**:
   - Typecheck with `pnpm check` (`vibelang`).
   - Enforce zero circular dependencies (`pnpm circular`), zero ESLint warnings + JSDoc + invariant rules, and `dprint` formatting (`pnpm lint`).

## Verification Commands

```bash
pnpm check                 # Typecheck src, test, and bench with vibelang
pnpm circular              # Verify zero circular imports
pnpm lint                  # ESLint (max-warnings=0) + dprint check
pnpm test                  # Full Vitest suite with 100% coverage thresholds
pnpm test:fuzz             # Deep fuzzing: 1,500 cases per seeded property (150 for the copy bound) on the fixed seed
pnpm bench                 # Parity gate, then hot-path benchmarks (first timed call, p50/p95/p99/IQR, ops/sec)
pnpm bench -- --smoke      # Fast benchmark smoke check for CI
pnpm formal                # Build the Lean 4 proofs, the axiom audit and the oracle (`cd formal && lake build`)
pnpm verify:lean-hygiene   # No sorry/admit/axiom/native_decide; every public theorem in #audit_proof
pnpm verify:smt            # Check source pins and rendered files, then solve every SMT query with Z3
pnpm verify:safety         # SAFETY.md matches src/ exactly (0 drift)
pnpm verify:differential   # Build the oracle and compare TypeScript with the Lean models
pnpm verify:all            # Every gate above plus negative controls, one GATE line each
pnpm build                 # Build ESM + CJS dist artifacts
node tools/packed-consumer.mjs  # Verify published tarball in a clean ESM+CJS consumer
```

Format code with `pnpm format` (`dprint fmt`) before committing.
