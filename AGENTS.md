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
- `formal/CodeStorageFormal.lean` — Lean 4 formal specification proving `validBranch` ref-namespace confinement, UTF-16 surrogate safety, `validRepo` segment safety, namespace URL separation, and `negotiation` ACK-oracle elimination (0 `sorry`, 0 custom axioms).
- `bench/run.ts` — reproducible microbenchmark harness (warmup + p50/p95/p99 + ops/sec + MB/s).
- `test/` — Vitest unit, browser-bundle, and adversarial fuzz suites (`*.fuzz.test.ts`).

## Hard Engineering Invariants

1. **Zero Node built-ins in `src/`** — the package runs in browsers, Workers, Node, and Bun (`test/BrowserBundle.test.ts` enforces this).
2. **100% test coverage on `src/`** — Vitest enforces 100% branches, functions, lines, and statements (`vitest.config.ts`). Keep benchmarks under `bench/` so they do not dilute source coverage.
3. **Security & telemetry hygiene** (also enforced by `PACKAGE.ts` `SecurityReview` targets):
   - Signing keys and signed JWTs never reach logs, spans, metrics, or errors; tokens travel strictly in `Authorization` headers.
   - Tokens are single-repo, least-scope, and capped at ≤ 1 hour (5 minutes default).
   - Free-text provider error messages are never copied into `CodeStorageError` or `GitRemoteError`.
   - Every buffered body read is bounded; redirects are never followed with credentials.
4. **Effect v4 + Viblang + ESLint invariants**:
   - Typecheck with `pnpm check` (`vibelang`).
   - Enforce zero circular dependencies (`pnpm circular`), zero ESLint warnings + JSDoc + invariant rules, and `dprint` formatting (`pnpm lint`).

## Verification Commands

```bash
pnpm check                 # Typecheck src, test, and bench with vibelang
pnpm circular              # Verify zero circular imports
pnpm lint                  # ESLint (max-warnings=0) + dprint check
pnpm test                  # Full Vitest suite with 100% coverage thresholds
pnpm test:fuzz             # Deep adversarial fuzzing (1,500+ cases per invariant)
pnpm bench                 # Reproducible hot-path benchmarks (p50/p95/p99/ops/sec)
pnpm bench -- --smoke      # Fast benchmark smoke check for CI
pnpm formal                # Verify Lean 4 proofs (`cd formal && lake build`)
pnpm build                 # Build ESM + CJS dist artifacts
node tools/packed-consumer.mjs  # Verify published tarball in a clean ESM+CJS consumer
```

Format code with `pnpm format` (`dprint fmt`) before committing.
