# `@smthrs/effect-code-storage`

## 0.1.0 (unreleased)

### Fixed

- The proxy now distinguishes failed branch lookups from network outages in
  request metrics and observations. Guests still receive an empty 502.
- `readFile` now applies the byte limit to the decoded body when the server
  compresses a file. Unencoded files keep their early size check.
- Listing methods reject empty continuation tokens on nonterminal pages.
  Malformed UTF-8 in successful JSON responses now yields `invalid_response`.
- Malformed retry hints and unsafe delays now leave the retry policy in control.
  HTTP dates are interpreted in UTC.

- The README told readers to depend on registry version `0.1.0`, which npm
  answers with 404. It now documents the build, pack and install-by-path route
  that `tools/packed-consumer.mjs` runs.
- `GitRemote.head` and `GitRemote.ref` with a credential report a browser's
  opaque redirect (status 0) as `unavailable`. They reported it as
  `invalid_response`, because the status gate was `status >= 300` alone.
- The `git.remote` attribute of the `GitRemote.head` and `GitRemote.ref` spans
  no longer carries a `user:password@` written into the remote's URL.
- `gitRemote` builds its URL on the new `Credentials.gitUrl`
  (`CODE_STORAGE_GIT_URL`), so a host on another deployment no longer gets a
  production git URL with a freshly signed token. It defaults to
  `https://<org>.code.storage`, as before.
- A repository name with an empty, `.` or `..` segment fails
  `invalid_argument` before a token is signed or a request sent, and is a
  `CodeStorageInvalidRepository` defect for `gitRemote`. `deleteRepo("")` no
  longer sends `DELETE /api/repos`.
- Requests that carry a token or credential never follow a redirect. A 3xx is
  `CodeStorageError` code `redirect`, `GitRemoteError` code `unavailable`, and
  a bodyless 502 from `GitProxy.uploadPack` counted as outcome `redirect`.
- `GitRemote.ref` fails `invalid_argument`, sending nothing, for a branch too
  long for one pkt-line (65,520 bytes), instead of sending a corrupt length.
- `GitProxy.uploadPack` records the end of a body with the request's logger,
  metric registry and clock when the server streams it with other services.

- Branch-scoped fetches now accept Git's gzip negotiation requests after a
  repository grows beyond a few dozen commits, keeping the 1 MiB limit on
  decoded bytes and the same branch checks.

### Added

- `readDiff`: what a ref changed since it split from another, or in its own
  commit, through `GET /api/repos/{repo}/diff`, in either ref namespace. The
  answer is capped (`maxBytes`, 8 MiB by default) and lists the changes that
  came without a patch.
- `skills/effect-code-storage/SKILL.md`, an agent skill, and
  `examples/offline-head.ts`, a read-only example that runs with no network,
  account or key. Both ship in the package. `test/Skill.test.ts` and
  `tools/packed-consumer.mjs` hold them to the real tarball and output.
- `CodeStorage.CodeStorage`: the Code Storage client as a service, with
  `layer(credentials)` and `layerConfig` (`CODE_STORAGE_ORG`,
  `CODE_STORAGE_KEY`, `CODE_STORAGE_API_URL`).
- `createRepo` (with a public GitHub upstream), `pullUpstream`, `listFiles`,
  `readFile` (capped at `maxBytes`) and `listCommits`, on the documented
  `/api/repos/...` routes.
- Per-request ES256 tokens signed with WebCrypto: one repository, the one
  scope the call needs, five minutes long.
- `CodeStorageError` with Code Storage's stable `code`, the HTTP status and
  `Retry-After`, never its free-text detail; `isTransient`.
- `GitRemote.head`: a git remote's HEAD commit and branch over smart HTTP,
  with no credential, reading at most the first ref line and 64 KiB. Packets
  are framed by bytes, so a non-ASCII branch reads back exactly; a service or
  HEAD line that isn't UTF-8 is `invalid_response`.
- One span and one count per call: `code_storage_requests` and
  `git_remote_requests`.
- `code_storage_bytes_read` by `operation`, and `bytesRead` on each page: the
  outbound transfer Code Storage bills, which its API doesn't report.
- `CodeStorageError.retryAfterMs` is now `retryAfterMillis`, the name
  `@smthrs/flow`'s `RetryPolicy` reads, so a flow waits Code Storage's
  `Retry-After`.
- An undocumented error code becomes its status's generic code, as the docs
  say, and stays on the error as `unknownCode`.
- Verification artifacts, none of which ship in the package: a multi-module
  Lean 4.35.0 library with an axiom audit and a differential oracle
  (`formal/`), a source-pinned SMT-LIB2 suite (`verify/smt/`), a zero-drift
  safety audit (`SAFETY.md`, `scripts/check-safety-audit.py`), model-based
  fuzzing (`test/ModelBased.fuzz.test.ts`), a Lean <-> TypeScript differential
  fuzzer (`tools/lean-differential.ts`), a parity gate in the benchmarks, and
  Uphill metrics (`.agents/uphill/`).
