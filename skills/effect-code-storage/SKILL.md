---
name: effect-code-storage
description: Use @smthrs/effect-code-storage, the Effect v4 client for Code Storage git hosting. Covers the install path (the package is not on the npm registry, so build and pack it from source and install the tarball by path), the single entry point with its CodeStorage, GitRemote and GitProxy namespaces, and a read-only example that runs offline with no account or key. Use when a task installs, imports or calls @smthrs/effect-code-storage.
---

# effect-code-storage

`@smthrs/effect-code-storage` is an Effect v4 client for [Code Storage](https://code.storage). It has one entry point:

```js
import { CodeStorage, GitProxy, GitRemote } from "@smthrs/effect-code-storage"
```

| Namespace     | Use it to                                                                                     | Needs a key |
| ------------- | --------------------------------------------------------------------------------------------- | ----------- |
| `GitRemote`   | Read any git remote's HEAD (`head`) or one branch (`ref`) over smart HTTP                     | No          |
| `CodeStorage` | Create a mirror of a public GitHub repository, sync it, list files, read a file, list commits | Yes         |
| `GitProxy`    | Proxy a guest's `git clone` read-only, adding the credential outside the guest                | Upstream's  |

The package ships ESM and CommonJS builds, imports no Node built-in, and takes its transport from Effect's
`HttpClient`. Its one peer dependency is `effect` 4.1.1 || ^4.2.1.

## Install

Version 0.1.0 is not on the npm registry: `https://registry.npmjs.org/@smthrs%2feffect-code-storage` answers 404.
Do not add a registry version to a manifest. Build the tarball from a checkout with Node 26.15.1 or later
and pnpm 12.30.1.

```sh
pnpm install --frozen-lockfile
pnpm build
node tools/packed-consumer.mjs
```

The last command writes `artifacts/smthrs-effect-code-storage-0.1.0.tgz`, installs it in a clean temporary project,
loads its ESM and CommonJS entry points and runs the example below against it. Pack with pnpm, as that script does:
pnpm applies `publishConfig.exports`, which points the entry at `dist/`. Then depend on the tarball by path:

```json
{
  "type": "module",
  "dependencies": {
    "@smthrs/effect-code-storage": "file:../effect-code-storage/artifacts/smthrs-effect-code-storage-0.1.0.tgz",
    "effect": "4.1.1 || ^4.2.1"
  }
}
```

## Offline example

[`examples/offline-head.ts`](../../examples/offline-head.ts) reads a git remote's HEAD against a scripted `fetch`. It
sends nothing to the network and needs no account, organization or signing key. Save it in the consumer project and
run `node offline-head.ts`.

```ts
// Reads a git remote's HEAD with no network, no account and no signing key.
// The scripted `fetch` below answers the one request `GitRemote.head` sends;
// the `.invalid` host can never resolve, so nothing here can reach a real remote.
import { GitRemote } from "@smthrs/effect-code-storage"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"

const remote = "https://git.invalid/fixture/repo.git"
const encoder = new TextEncoder()
/** A pkt-line: a 4-hex-digit length that counts itself, then the line. */
const pkt = (line: string) => `${(encoder.encode(line).length + 4).toString(16).padStart(4, "0")}${line}`
const advertisement = [
  pkt("# service=git-upload-pack\n"),
  "0000",
  pkt("d0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9 HEAD\0symref=HEAD:refs/heads/main\n"),
  "0000"
].join("")

const fixture: typeof globalThis.fetch = async (input) => {
  const request = input instanceof Request ? input : new Request(input)
  if (request.method !== "GET" || request.url !== `${remote}/info/refs?service=git-upload-pack`) {
    return new Response(null, { status: 404 })
  }
  return new Response(advertisement, {
    headers: { "content-type": "application/x-git-upload-pack-advertisement" }
  })
}

const offline = Layer.provide(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.Fetch, fixture))
const head = await Effect.runPromise(GitRemote.head(remote).pipe(Effect.provide(offline)))
console.log(JSON.stringify(head))
```

It prints:

```text
{"sha":"d0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9","branch":"main"}
```

Use the same seam in tests: provide `FetchHttpClient.layer` with a scripted `FetchHttpClient.Fetch`, as
`test/fixtures.ts` does for the whole Code Storage API.

## Calls that need credentials

Every `CodeStorage` call signs its own ES256 token with the organization's key. There is no anonymous access.
`CodeStorage.CodeStorage.layerConfig` reads `CODE_STORAGE_ORG` and `CODE_STORAGE_KEY` from Effect's `Config`. The
README's quickstart, [`docs/README.md`](../../docs/README.md) and [`docs/api.md`](../../docs/api.md) hold the contract.

- Never write a signing key or a signed token to a log, span, metric, error, URL or file. The package keeps them in
  the `Authorization` header only.
- Never ask a person for a key in order to run the offline example or the test suite. Neither needs one.
- Failures are typed: `CodeStorageError` and `GitRemoteError` carry a stable `code` and the HTTP status, never the
  provider's text. `CodeStorage.isTransient` says which ones may succeed on another try.
