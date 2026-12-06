# `@smthrs/effect-code-storage`

[![Verify packages](https://github.com/smithersai/effect-code-storage/actions/workflows/check.yml/badge.svg)](https://github.com/smithersai/effect-code-storage/actions/workflows/check.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Code Storage](https://code.storage), Pierre's git hosting, for Effect
programs. Import a public GitHub repository with no GitHub App, start its
sync, list its files, read a file, and list its commits, branches and tags. Every request carries
its own short ES256 token, signed with WebCrypto by your organization's key,
for one repository and one scope. Failures are typed, bodies are bounded, and
nothing the server says in free text reaches your errors or telemetry.
`GitRemote.head` reads any git remote's default branch and commit over smart
HTTP with no credential, which is what you need to know before you import.

It uses Effect's `HttpClient` and imports no Node built-in, so it runs in a
browser, a Worker, Node and Bun.

**Documentation:** [`docs/`](docs/README.md) · **Contributor & Agent Guide:** [`AGENTS.md`](AGENTS.md)

## Install

Install the library with its matching peer dependencies.

```json
{
  "dependencies": {
    "@smthrs/effect-code-storage": "0.1.0",
    "effect": "4.1.1"
  }
}
```

Code Storage needs an organization and a signing key: sign up, create the
organization, and create a key on its Keys page. There is no anonymous access.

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

## Verification, Formal Proofs, Fuzzing & Benchmarks

| Pillar               | Command                                        | What it verifies                                                                                                                                                                                                                                                                       |
| -------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck & lint     | `pnpm check && pnpm circular && pnpm lint`     | Viblang typecheck, acyclic module graph, ESLint invariants (`--max-warnings=0`), and `dprint` formatting                                                                                                                                                                               |
| Unit & 100% coverage | `pnpm test`                                    | Behavioral, browser-bundle, security, and fuzz tests with 100% branch/function/line/statement coverage on `src/`                                                                                                                                                                       |
| Adversarial fuzzing  | `pnpm test:fuzz`                               | 1,500+ randomized & mutated cases across `scopedGit.validBranch`, UTF-16 surrogates, repo paths, pkt-line chunk splits, and `negotiation`                                                                                                                                              |
| Formal verification  | `pnpm formal` (`cd formal && lake build`)      | Lean 4 proofs ([`formal/CodeStorageFormal.lean`](formal/CodeStorageFormal.lean)) of `validBranch` ref-namespace confinement, UTF-16 surrogate safety, `validRepo` segment confinement, namespace URL separation, and `negotiation` ACK-oracle elimination (0 `sorry`, 0 custom axioms) |
| Benchmarks           | `pnpm bench` (`pnpm bench -- --smoke` in CI)   | Warmup + p50/p95/p99 latency, ops/sec, and MB/s throughput for branch validation, proxy classification, pkt-line framing, and bounded streaming ([`bench/run.ts`](bench/run.ts))                                                                                                       |
| Packed consumer      | `pnpm build && node tools/packed-consumer.mjs` | Verifies packed ESM + CJS entrypoints and type declarations in a clean isolated consumer                                                                                                                                                                                               |

## Learn more

- [Overview](docs/README.md): what the package guarantees, and Code Storage's
  facts it relies on.
- [API reference](docs/api.md): every export.
- [Contributor & agent conventions](AGENTS.md): architecture, security invariants, and workflow commands.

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
