# `@smthrs/effect-code-storage`

[![Verify packages](https://github.com/smithersai/effect-code-storage/actions/workflows/check.yml/badge.svg)](https://github.com/smithersai/effect-code-storage/actions/workflows/check.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Code Storage](https://code.storage), Pierre's git hosting, for Effect
programs. Import a public GitHub repository with no GitHub App, start its
sync, list its files, read a file, list its commits, branches and tags, and
read what a branch changed. Every request carries
its own short ES256 token, signed with WebCrypto by your organization's key,
for one repository and one scope. Failures are typed, bodies are bounded, and
nothing the server says in free text reaches your errors or telemetry.
`GitRemote.head` reads any git remote's default branch and commit over smart
HTTP with no credential, which is what you need to know before you import.
`GitProxy.classify` identifies read-only Git requests locally.
`GitProxy.uploadPack` handles them for a client cloning from an upstream remote.

It uses Effect's `HttpClient` and imports no Node built-in, so it runs in a
browser, a Worker, Node and Bun.

**Documentation:** [`docs/`](docs/README.md) · **Contributor & Agent Guide:** [`AGENTS.md`](AGENTS.md)

## Streaming a file

`streamFile` returns `{ stream, blobSha, release }`. Read the stream once and
set your own byte limit. If you only needed the metadata, run `yield* file.release`
to close the unopened response. Releasing it again is safe. After the first
pull, stream finalization handles interruption, early stop and completion.

## Install

Version 0.1.0 is not on the npm registry yet:
`https://registry.npmjs.org/@smthrs%2feffect-code-storage` answers 404, so a
registry version in a manifest fails to install. Until the
[release workflow](#release) runs, build the tarball from this repository and
install it by path. Use Node 26.15.1 or later and pnpm 12.30.1.

```sh
jj git clone https://github.com/smithersai/effect-code-storage.git
cd effect-code-storage
pnpm install --frozen-lockfile
pnpm build
node tools/packed-consumer.mjs
```

The last command writes `artifacts/smthrs-effect-code-storage-0.1.0.tgz`,
installs it in a clean temporary project, loads its ESM and CommonJS entry
points, and runs the offline example below against it. Pack with pnpm, as that
script does: pnpm applies `publishConfig.exports`, which points the entry at
`dist/`.

In your project, depend on the tarball by path, with the matching peer
dependency:

```json
{
  "type": "module",
  "dependencies": {
    "@smthrs/effect-code-storage": "file:../effect-code-storage/artifacts/smthrs-effect-code-storage-0.1.0.tgz",
    "effect": "4.1.1 || ^4.2.1"
  }
}
```

### Check a local change

From the repository root after installing dependencies, exercise the source directly.

```sh
pnpm exec vitest run --no-coverage test/Bounded.test.ts test/Skill.test.ts
node examples/offline-head.ts
```

The focused tests cover packet boundaries and the documented install path.
The example should print the same `main` branch and commit shown below.
Before sharing a build, rerun `pnpm build` and `node tools/packed-consumer.mjs`
to check both module formats from a freshly packed tarball.

### Try it offline

[`examples/offline-head.ts`](examples/offline-head.ts) reads a git remote's
HEAD against a scripted `fetch`. It sends nothing to the network and needs no
account, organization or signing key. Copy it into your project and run it:

```sh
node offline-head.ts
```

```text
{"sha":"d0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9","branch":"main"}
```

### Agent skill

[`skills/effect-code-storage/SKILL.md`](skills/effect-code-storage/SKILL.md)
gives a coding agent this install path, the entry point and the offline
example. It ships in the package, and the skills CLI installs it from this
repository:

```sh
npx skills add smithersai/effect-code-storage --skill effect-code-storage
```

### Credentials

Code Storage needs an organization and a signing key: sign up, create the
organization, and create a key on its Keys page. There is no anonymous access.
`GitRemote` reads a public remote without one.

## Quickstart

```ts
import { CodeStorage, GitRemote } from "@smthrs/effect-code-storage"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"

const program = Effect.gen(function*() {
  const head = yield* GitRemote.head("https://github.com/octocat/Spoon-Knife.git")
  const storage = yield* CodeStorage.CodeStorage
  yield* storage.createRepo({
    name: "github/octocat/spoon-knife",
    defaultBranch: head.branch,
    github: { owner: "octocat", name: "Spoon-Knife" }
  })
  yield* storage.pullUpstream("github/octocat/spoon-knife")
  // Until the first sync finishes, calls fail with `sync_in_progress`: retry them.
})

const layer = Layer.provideMerge(CodeStorage.CodeStorage.layerConfig, FetchHttpClient.layer)
// CODE_STORAGE_ORG and CODE_STORAGE_KEY come from the environment.
Effect.runPromise(program.pipe(Effect.provide(layer)))
```

## Verification, Testing, Safety Audit & Benchmarks

Every number below is the output of the command beside it (the benchmark latencies vary from run to run), from one run on 2026-12-06 in a 4-vCPU Cloudflare container (Node 26.5.0, Lean 4.35.0, Z3 4.8.12), except the tests and safety audit rows, which are from a run on 2026-12-28 (Node 26.15.1).

| Pillar              | Command                                        | Result                                                                                                                                                                                                                                                                                 |
| ------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck and lint  | `pnpm check && pnpm circular && pnpm lint`     | Viblang typecheck, acyclic module graph, ESLint with `--max-warnings=0`, `dprint` formatting                                                                                                                                                                                           |
| Tests and coverage  | `pnpm test`                                    | 757 tests pass, 1 skipped (the live round trip, which needs credentials); 100% branch, function, line and statement coverage on `src/`                                                                                                                                                 |
| Lean 4 proofs       | `pnpm formal`                                  | 104 theorems in 10 modules ([`formal/CodeStorageFormal/`](formal/CodeStorageFormal/)); `#audit_proof` checks all 99 public theorems for standard axioms only; 0 `sorry`, 0 custom axioms, 0 warnings                                                                                   |
| SMT-LIB2 proofs     | `pnpm verify:smt`                              | 18 theorems, 54 Z3 queries as expected (18 `unsat` proofs, 18 `sat` vacuity checks, 18 `sat` sensitivity checks); 22 source pins in [`model_pins.json`](verify/smt/model_pins.json); `--self-test` proves the drift guard fails closed on 5 pin-file mutations and 22 source mutations |
| Differential oracle | `pnpm verify:differential`                     | 12,415 seeded vectors over 7 targets, 0 mismatches between the TypeScript implementation and the Lean models ([`tools/lean-differential.ts`](tools/lean-differential.ts))                                                                                                              |
| Fuzzing             | `pnpm test:fuzz`                               | 17 properties in 4 suites pass at 1,500 cases per seeded property: adversarial names and wire data, and model-based checks of what the proofs state ([`test/ModelBased.fuzz.test.ts`](test/ModelBased.fuzz.test.ts))                                                                   |
| Safety audit        | `pnpm verify:safety`                           | [`SAFETY.md`](SAFETY.md): 56 scopes and 161 trust-boundary operations in 9 files, 0 drift; 33 scopes backed by a formal proof; 2 defects found and fixed                                                                                                                               |
| Benchmarks          | `pnpm bench`                                   | Parity gate: 8,888 checks against independent references, 0 mismatches; then the table below                                                                                                                                                                                           |
| Continuous metrics  | `npx uphill`                                   | Formal Verification 93, Safety Audit 98, Tests & Fuzzing 95, Footprint 91, Documentation 100 ([`.agents/uphill/`](.agents/uphill/uphill.yaml))                                                                                                                                         |
| Packed consumer     | `pnpm build && node tools/packed-consumer.mjs` | Packed ESM and CJS entry points and type declarations load in a clean consumer, and the offline example runs against the tarball                                                                                                                                                       |

What the proofs cover: `validBranch` confines a scoped guest to one ref and cannot inject a line or capability; `validRepo` cannot reach another repository's route; `negotiation` strips every `have` and admits only the branch tip; a pkt-line length reads back as written; `readAtMost` returns exactly the first `maxBytes` bytes however the network cuts the stream; `readPackets` copies each byte at most 3 times; a credentialed answer is read only for statuses 1 to 299; a token lives 300 seconds; a default remote URL never equals an ephemeral one.

The `readPackets` copy-bound property is the exception to the fuzzing count above: it runs a tenth of the configured cases (at least 24), so 150 under `pnpm test:fuzz`. Plain `pnpm test` defaults to 250 configured cases.

Benchmarks, 300 interleaved warm samples each after the parity gate (latency per call in microseconds). First is the first timed call; the parity gate has already run the same code, so it is not a cold start:

| Benchmark                                            | First |   p50 |    p95 |    p99 |   IQR |   ops/sec |   MB/s |
| ---------------------------------------------------- | ----: | ----: | -----: | -----: | ----: | --------: | -----: |
| `scopedGit.validBranch` (4 valid branches)           | 110.7 |  0.90 |   1.33 |   1.55 |  0.27 | 1,035,616 |      - |
| `scopedGit.validBranch` (8 adversarial rejections)   |  68.1 |  9.13 |  10.37 |  10.98 |  0.92 |   107,776 |      - |
| `GitProxy.classify` (4 smart-HTTP routes)            | 103.5 |  4.02 |   5.19 |   5.77 |  0.75 |   240,885 |      - |
| `scopedGit.packet` + `negotiation` (want/have strip) | 105.2 |  4.21 |   8.92 |  10.26 |  1.46 |   206,298 |      - |
| `bounded.readAtMost` (32 x 1 KiB chunks)             | 138.7 | 18.24 |  52.42 |  71.59 |  6.64 |    42,869 | 1339.7 |
| `bounded.readPackets` (256 pkt-lines, 17.0 KiB)      |  98.3 | 39.09 | 116.37 | 171.98 | 14.84 |    21,008 |  348.8 |

CI runs these in [`check.yml`](.github/workflows/check.yml), [`verify.yml`](.github/workflows/verify.yml), [`fuzz.yml`](.github/workflows/fuzz.yml) (nightly on a fresh seed at 20,000 cases per property) and [`uphill.yml`](.github/workflows/uphill.yml).

## Learn more

- [Overview](docs/README.md): what the package guarantees, and Code Storage's
  facts it relies on.
- [API reference](docs/api.md): every export.
- [Contributor & agent conventions](AGENTS.md): architecture, security invariants, and workflow commands.
- [Safety audit](SAFETY.md): every trust-boundary operation in `src/` and the proofs behind it.

Read limits are non-negative safe integers (zero permits only empty files).
Invalid `readFile.maxBytes` fails with `invalid_argument` before any HTTP request,
with the usual request span and outcome counter. Unknown codes appear in error
messages only as lowercase identifiers of at most 64 characters. Transient HTTP
statuses are 500, 502, 503 and 504; documented transient codes still apply.

`yield* storage.deleteRepo(name)` retires a repository with only `repo:write`
on that name. Success means deletion accepted; physical cleanup is asynchronous.
Missing and already-deleted repositories remain typed `CodeStorageError`s.
See [retiring a repository](docs/README.md#retiring-a-repository) for the contract.

## Release

The manual [release workflow](.github/workflows/release.yml) verifies the source, installs the packed output in a clean consumer, and publishes that same tarball. Configure the npm GitHub Actions trusted publisher for this repository with workflow filename `release.yml` and environment `npm-publish`.

## Shared lifecycle code

[Smithers SDK](https://github.com/smithersai/smithers/tree/00e4e7a05958921c59b8425434b745b26abf4895/packages/effect-code-storage) maintains the
Code Storage response scopes and stream ownership tests. This package pins those files locally so
tests and builds work offline. `pnpm check:lifecycle` verifies their bytes against
[`tools/sdk-lifecycle.sha256`](tools/sdk-lifecycle.sha256).

To update, land the source and fixture changes in Smithers first. Copy every
listed file from the same SDK revision, relative to the linked directory.
Update both revision links, regenerate the checksums and run `pnpm check` and
`pnpm test`. Keep client-specific behavior outside the pinned files.

## Checking the documented behavior

The delete tests use a local HTTP server. They check that a lost response counts as one transport failure
with no automatic retry. If reading an error body fails, the original HTTP status is preserved.

After installing dependencies, run `pnpm test` from the repository root.

See [DeleteRepo.test.ts](test/DeleteRepo.test.ts).
Update this page in the same change as a [linked test](.smithers/doc-tests.json).
