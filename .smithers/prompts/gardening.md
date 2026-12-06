# Daily Gardening Prompt - `smithersai/effect-code-storage`

Run a thorough, maintainer-grade daily gardening pass on `smithersai/effect-code-storage`. Act as an owner of the repository: verify every claim against live code and tests, land small high-signal improvements cleanly on `main` via isolated `jj` clones/workspaces (never invoke `git` directly), and clearly flag blockers that need human judgment.

## 1. Dead Code, Stray Artifacts & Loose Ends
- Audit `src/`, `test/`, `scripts/`, `tools/`, and `docs/` for dead code, unused exports, circular imports (`pnpm circular`), and Effect LS warnings (`EK*`).
- Keep `src/internal/scopedGit.ts`'s `validBranch` strict (rejecting bare `"@"`, unpaired UTF-16 surrogates, traversal, and invalid git ref patterns) and preserve linear-growth benchmark stability under v8 coverage.

## 2. Unblocked Open Issues & Pull Requests
- Triage open PRs and issues; close resolved items with exact commit SHAs.
- Track upstream `effect` (currently `4.1.1`), `vibelang` (`0.0.13`), and `@smthrs/*` (`1.0.0-rc.23`) version drift against newer npm releases and test upgrades cleanly.

## 3. Strict Docs & API Parity
- Keep `README.md`, `docs/README.md`, `docs/api.md`, and `docs/guides/*.md` strictly in sync with `src/CodeStorage.ts` and `src/index.ts` (including `RefNamespace`, `ListBranchesOptions`, `CreateBranchOptions`, `CreatedBranch`, `CodeStorageInvalidRepository`, and `streamFile`).
- Ensure `dprint check` and `eslint src --max-warnings=0` pass cleanly.

## 4. Tests (100% Coverage Gate) & Packed Consumer Verification
- Run `pnpm check`, `pnpm circular`, `pnpm lint`, `pnpm test` (**100% Stmts/Branches/Funcs/Lines** coverage gate), `pnpm build`, and `node tools/packed-consumer.mjs`.
- Add concurrency, cancellation, error-mapping, and security regression tests whenever touching proxy or streaming paths while preserving 100% coverage.

## 5. Graduated Deterministic Smithers Cloud Crons
The following recurring checks have already graduated into deterministic Smithers Cloud workflows in `.smithers/workflows/` (registered in `.smithers/factory.json`):
- **`gardening`** (`55 8 * * *` America/Los_Angeles + manual): Daily gardening verification (prompt check, `pnpm check`, `pnpm circular`, `pnpm lint`, 100% coverage `pnpm test`, `pnpm build`, and `node tools/packed-consumer.mjs`).
- **`deps-rebuild`** (`30 5 * * *` America/Los_Angeles + manual): Checks npm `effect` / `vibelang` / `@smthrs/*` drift, runs `pnpm check`, `pnpm lint`, 100% coverage `pnpm test`, `pnpm build`, and `node tools/packed-consumer.mjs`.

## 6. Report & Flag Blockers
End every gardening run with:
1. Exact pushed commit SHAs and full verification summary (`check`, `circular`, `lint`, `test` 100% coverage, `build`, `packed-consumer`).
2. PRs/issues triaged with evidence.
3. Major issues or breaking `effect` upgrade blockers clearly flagged for Will.
