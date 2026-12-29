/**
 * Code Storage, Pierre's git hosting (code.storage), as an Effect service.
 *
 * Code Storage is git over HTTPS for programs: a repository can mirror an
 * upstream such as a public GitHub repository, and its files, trees and
 * commits read through a small HTTP API. This module is a client for the part
 * of that API a host needs to import a public GitHub repository and browse
 * it: create a repository with an upstream, start its sync, list its files,
 * read a file, list commits, compare two refs, list its branches and tags, and
 * retire a repository.
 *
 * - Every request carries its own ES256 JWT, signed with WebCrypto by the
 *   organization's key: one repository, only the scope the call needs, five
 *   minutes long. The key and the tokens never reach a span, a log or an
 *   error.
 * - Failures are a {@link CodeStorageError} carrying Code Storage's stable
 *   `code` and HTTP status, never its free-text `detail`.
 *   {@link isTransient} says which are worth retrying; retrying is the
 *   caller's choice, for example a durable flow's `RetryPolicy`.
 * - Buffered body reads are bounded; original-file streams consume chunks on demand.
 * - Each call is one span, `CodeStorage.<operation>`, and one count on
 *   `code_storage_requests` by `operation` and `outcome`. Every body byte it
 *   receives counts on `code_storage_bytes_read` by `operation`: Code Storage
 *   bills outbound transfer, so this is the spend to watch.
 *
 * It uses Effect's `HttpClient`, so it runs wherever the host provides one: a
 * browser, a Worker, Node or Bun.
 *
 * @since 0.1.0
 */

import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Metric from "effect/Metric"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import type * as GitRemote from "./GitRemote.ts"
import { isReadLimit, readAtMost } from "./internal/bounded.ts"
import { isRedirect, withoutRedirects } from "./internal/redirects.ts"
import { execute, openStream, ownBody } from "./internal/responseScope.ts"
import * as Token from "./internal/token.ts"

/**
 * What a call was doing when it failed. `configure` is building the layer:
 * importing the key.
 *
 * @category models
 * @since 0.1.0
 */
export type Operation =
  | "configure"
  | "createRepo"
  | "deleteRepo"
  | "pullUpstream"
  | "listFiles"
  | "readFile"
  | "listCommits"
  | "listBranches"
  | "listTags"
  | "createBranch"
  | "readDiff"

/**
 * A Code Storage call that failed.
 *
 * - `code` is Code Storage's own stable snake_case code when it answered with
 *   a documented one (`sync_in_progress`, `repository_not_found`,
 *   `rate_limited`, ...), its generic code for the status otherwise, or one of
 *   this client's: `transport` (no answer), `invalid_response` (an answer it
 *   couldn't read), `redirect` (a 3xx answer, which the client never follows:
 *   following would send the token to an origin the host never named),
 *   `too_large` (a file or diff over `maxBytes`), `invalid_argument` (a malformed
 *   repository name or invalid read limit) and `invalid_key` (the key didn't
 *   import). A code the docs don't list becomes the status's generic code, as
 *   the docs say to treat it.
 * - `unknownCode` is that undocumented code, kept for diagnosis only. Messages
 *   include it only as a lowercase identifier of at most 64 characters. Branch
 *   on `code`.
 * - `status` is the HTTP status, when there was one.
 * - `retryAfterMillis` is the server's `Retry-After` in milliseconds, when it
 *   sent one. `@smthrs/flow`'s `RetryPolicy` waits it instead of its backoff.
 * - `size` is a too-large file's size, when the server declared it.
 *
 * @category errors
 * @since 0.1.0
 */
export class CodeStorageError extends Schema.TaggedError<CodeStorageError>()(
  "@smthrs/effect-code-storage/CodeStorageError",
  {
    operation: Schema.Literals([
      "configure",
      "createRepo",
      "deleteRepo",
      "pullUpstream",
      "listFiles",
      "readFile",
      "listCommits",
      "listBranches",
      "listTags",
      "createBranch",
      "readDiff"
    ]),
    code: Schema.String,
    status: Schema.optional(Schema.Number),
    retryAfterMillis: Schema.optional(Schema.Number),
    size: Schema.optional(Schema.Number),
    unknownCode: Schema.optional(Schema.String)
  }
) {
  /**
   * The operation, the code, the status and any undocumented code, never any
   * text from the server.
   *
   * @since 0.1.0
   */
  override get message(): string {
    const unknown = this.unknownCode !== undefined && /^[a-z][a-z0-9_]{0,63}$/.test(this.unknownCode)
      ? `, unknown code ${this.unknownCode}`
      : ""
    return `Code Storage ${this.operation} failed: ${this.code}${
      this.status === undefined ? "" : ` (${this.status}${unknown})`
    }`
  }
}

/**
 * The defect `gitRemote` dies with for a malformed repository name: an
 * unpaired UTF-16 surrogate, or a `/`-separated segment that is empty, `.` or
 * `..`. It carries no part of the name.
 *
 * @category errors
 * @since 0.2.0
 */
export class CodeStorageInvalidRepository extends Schema.TaggedError<CodeStorageInvalidRepository>()(
  "@smthrs/effect-code-storage/CodeStorageInvalidRepository",
  {}
) {
  /**
   * A fixed message, never the name.
   *
   * @since 0.2.0
   */
  override get message(): string {
    return "Code Storage gitRemote: invalid repository name"
  }
}

const transientCodes: ReadonlySet<string> = new Set([
  "transport",
  "request_timeout",
  "rate_limited",
  "sync_in_progress",
  "repository_thawing",
  "authentication_unavailable"
])

/**
 * Whether a failure may succeed when tried again unchanged: no answer, a
 * timeout, HTTP 500/502/503/504, a rate limit, a sync or a thaw still running, or the server
 * briefly unable to check credentials.
 *
 * @category errors
 * @since 0.1.0
 */
export const isTransient = (error: CodeStorageError): boolean =>
  transientCodes.has(error.code) || (error.status !== undefined && [500, 502, 503, 504].includes(error.status))

/**
 * The organization a host acts as: its name, its ES256 signing key (a PKCS#8
 * PEM from Code Storage's Keys page), and optionally the API's origin, which
 * defaults to `https://api.<org>.code.storage`, and the git remotes' origin,
 * which defaults to `https://<org>.code.storage`. A host that points `apiUrl`
 * at another deployment, such as staging, points `gitUrl` there too: each
 * defaults on its own, to production.
 *
 * @category models
 * @since 0.1.0
 */
export interface Credentials {
  readonly org: string
  readonly key: Redacted.Redacted<string>
  readonly apiUrl?: string | undefined
  /**
   * The origin `gitRemote` builds its URL on, without a trailing slash.
   *
   * @since 0.2.0
   */
  readonly gitUrl?: string | undefined
}

/**
 * Reads {@link Credentials} from `CODE_STORAGE_ORG`, `CODE_STORAGE_KEY` (as a
 * redacted value) and the optional `CODE_STORAGE_API_URL` and
 * `CODE_STORAGE_GIT_URL`.
 *
 * @category configuration
 * @since 0.1.0
 */
export const config: Config.Config<Credentials> = Config.all({
  org: Config.String("CODE_STORAGE_ORG"),
  key: Config.Redacted("CODE_STORAGE_KEY"),
  apiUrl: Config.option(Config.String("CODE_STORAGE_API_URL")),
  gitUrl: Config.option(Config.String("CODE_STORAGE_GIT_URL"))
}).pipe(
  Config.map(({ org, key, apiUrl, gitUrl }) => ({
    org,
    key,
    apiUrl: Option.getOrUndefined(apiUrl),
    gitUrl: Option.getOrUndefined(gitUrl)
  }))
)

/**
 * A public GitHub repository to mirror, without a GitHub App installation.
 * Code Storage syncs it once, when asked ({@link CodeStorage} `pullUpstream`).
 *
 * @category models
 * @since 0.1.0
 */
export interface GitHubUpstream {
  readonly owner: string
  readonly name: string
}

/**
 * A repository to create. `name` may contain `/`. `defaultBranch` defaults to
 * `main` on Code Storage's side; a mirror should name the upstream's.
 *
 * @category models
 * @since 0.1.0
 */
export interface CreateRepoOptions {
  readonly name: string
  readonly defaultBranch?: string | undefined
  readonly github?: GitHubUpstream | undefined
}

/**
 * The repository a create answered with, and whether this call created it
 * (`false` when it already existed: creating is idempotent by name).
 *
 * @category models
 * @since 0.1.0
 */
export interface CreatedRepo {
  readonly name: string
  readonly created: boolean
}

/**
 * Code Storage ref namespace. Ephemeral refs share objects but never sync upstream.
 *
 * @category models
 * @since 0.2.0
 */
export type RefNamespace = "default" | "ephemeral"

/**
 * Branch listing options, including its namespace.
 *
 * @category models
 * @since 0.2.0
 */
export interface ListBranchesOptions extends ListRefsOptions {
  readonly namespace?: RefNamespace | undefined
}

/**
 * Which files to list: at `ref` (default: the default branch), under `path`,
 * all descendants when `recursive`, one page of at most `limit` (Code Storage
 * allows up to 5,000), from `cursor`.
 *
 * @category models
 * @since 0.1.0
 */
export interface ListFilesOptions {
  /** Ref namespace; omitted means the default namespace. */
  readonly namespace?: RefNamespace | undefined
  readonly ref?: string | undefined
  readonly path?: string | undefined
  readonly recursive?: boolean | undefined
  readonly cursor?: string | undefined
  readonly limit?: number | undefined
}

/**
 * One tree entry. `type` is `blob`, `tree`, `symlink` or `submodule`; `mode`
 * is git's six-digit mode.
 *
 * @category models
 * @since 0.1.0
 */
export interface FileEntry {
  readonly path: string
  readonly type: string
  readonly mode: string
}

/**
 * One page of a listing: the ref it resolved, every blob's path, every entry,
 * the cursor of the next page when there is one, and the size of the answer in
 * bytes, for a host that meters what it reads.
 *
 * @category models
 * @since 0.1.0
 */
export interface FilesPage {
  readonly ref: string
  readonly paths: ReadonlyArray<string>
  readonly entries: ReadonlyArray<FileEntry>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}

/**
 * A file to read at `ref` (default: the default branch). A file over
 * `maxBytes` fails with `too_large` and is not read past the cap.
 *
 * @category models
 * @since 0.1.0
 */
export interface ReadFileOptions {
  /** Ref namespace; omitted means the default namespace. */
  readonly namespace?: RefNamespace | undefined
  readonly path: string
  readonly ref?: string | undefined
  /** Non-negative safe integer; invalid caps fail with invalid_argument before HTTP. */
  readonly maxBytes: number
}

/**
 * A file's bytes, and its git blob id when the server sent it. The bytes read
 * are `bytes.length`.
 *
 * @category models
 * @since 0.1.0
 */
export interface FileContents {
  readonly bytes: Uint8Array
  readonly blobSha: string | undefined
}

/**
 * Which commits to list: from `ref` (default: the default branch), touching
 * `path`, one page of `limit` (default 20) from `cursor`.
 *
 * @category models
 * @since 0.1.0
 */
export interface ListCommitsOptions {
  /** Ref namespace; omitted means the default namespace. */
  readonly namespace?: RefNamespace | undefined
  readonly ref?: string | undefined
  readonly path?: string | undefined
  readonly cursor?: string | undefined
  readonly limit?: number | undefined
}

/**
 * A commit: its id, parents, whole message, author and the author's
 * timestamp (RFC 3339).
 *
 * @category models
 * @since 0.1.0
 */
export interface Commit {
  readonly sha: string
  readonly parentShas: ReadonlyArray<string>
  readonly message: string
  readonly authorName: string
  readonly authorEmail: string
  readonly date: string
}

/**
 * One page of commits, newest first, the cursor of the next page, and the size
 * of the answer in bytes.
 *
 * @category models
 * @since 0.1.0
 */
export interface CommitsPage {
  readonly commits: ReadonlyArray<Commit>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}

/**
 * Which page of branches or tags to list: one page of `limit` (Code Storage's
 * default is 20) from `cursor`.
 *
 * @category models
 * @since 0.1.0
 */
export interface ListRefsOptions {
  readonly cursor?: string | undefined
  readonly limit?: number | undefined
}

/**
 * A branch: its short name, its head commit, and when it was created
 * (ISO 8601).
 *
 * @category models
 * @since 0.1.0
 */
export interface Branch {
  readonly name: string
  readonly sha: string
  readonly createdAt: string
}

/**
 * One page of branches, the cursor of the next page, and the size of the
 * answer in bytes.
 *
 * @category models
 * @since 0.1.0
 */
export interface BranchesPage {
  readonly branches: ReadonlyArray<Branch>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}

/**
 * A tag: its short name and the commit it names, dereferenced for an
 * annotated tag.
 *
 * @category models
 * @since 0.1.0
 */
export interface Tag {
  readonly name: string
  readonly sha: string
}

/**
 * One page of tags, in lexical order, the cursor of the next page, and the
 * size of the answer in bytes.
 *
 * @category models
 * @since 0.1.0
 */
export interface TagsPage {
  readonly tags: ReadonlyArray<Tag>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}

/**
 * A branch to create: its name, and the ref or commit it starts from, such as
 * the default branch's name.
 *
 * @category models
 * @since 0.2.0
 */
export interface CreateBranchOptions {
  /** Destination namespace; omitted means the default namespace. */
  readonly namespace?: RefNamespace | undefined
  /** Source namespace; omitted means the default namespace. */
  readonly fromNamespace?: RefNamespace | undefined
  readonly branch: string
  readonly from: string
  /**
   * Moves `branch` to `from` when it exists, fast-forward or not, instead of
   * failing `conflict`: the provider's `force`.
   *
   * @since 0.2.0
   */
  readonly force?: boolean | undefined
}

/**
 * A branch Code Storage created: its name and the commit it starts at, when
 * Code Storage said.
 *
 * @category models
 * @since 0.2.0
 */
export interface CreatedBranch {
  readonly branch: string
  readonly sha: string | undefined
}

/**
 * What to compare. With `base`, the diff starts at the merge base of `base` and
 * `ref`, as `git diff base...ref` does: only what `ref` changed since the two
 * split. Without it, `ref`'s commit is compared with its parent.
 *
 * @category models
 * @since 0.2.0
 */
export interface ReadDiffOptions {
  /** The branch, tag or commit whose changes to read. Empty fails with invalid_argument before HTTP. */
  readonly ref: string
  /** Namespace of `ref`; omitted means the default namespace. */
  readonly namespace?: RefNamespace | undefined
  /**
   * The branch, tag or commit to compare against; omitted means `ref`'s parent.
   * An empty string fails with invalid_argument before HTTP.
   */
  readonly base?: string | undefined
  /** Namespace of `base`; omitted means the default namespace. Without a `base` it fails with invalid_argument. */
  readonly baseNamespace?: RefNamespace | undefined
  /** Files or directories to keep; omitted or empty means every change. */
  readonly paths?: ReadonlyArray<string> | undefined
  /**
   * Makes the files' `patch`es, joined in order, a patch `git apply` accepts on
   * the merge base. Off, Code Storage suppresses whitespace changes for review.
   */
  readonly gitApply?: boolean | undefined
  /**
   * The most the answer may be, in bytes of JSON (default 8 MiB). A non-negative
   * safe integer; invalid caps fail with invalid_argument before HTTP.
   */
  readonly maxBytes?: number | undefined
}

/**
 * A changed file without its patch: git's status letter as sent (`A`, `M`,
 * `D`, `R`, `C` or `T`), its size in bytes, and `oldPath` when Code Storage
 * sent one, as it does for a rename.
 *
 * @category models
 * @since 0.2.0
 */
export interface ChangedFile {
  readonly path: string
  readonly oldPath: string | undefined
  readonly state: string
  readonly size: number
}

/**
 * A changed file with its raw unified diff and its line counts.
 *
 * @category models
 * @since 0.2.0
 */
export interface FileDiff extends ChangedFile {
  readonly patch: string
  readonly additions: number
  readonly deletions: number
}

/**
 * How much a diff changes, over all its files.
 *
 * @category models
 * @since 0.2.0
 */
export interface DiffStats {
  readonly files: number
  readonly additions: number
  readonly deletions: number
}

/**
 * A diff: the commit `ref` resolved to, the commit `base` resolved to and the
 * merge base it starts at (both `undefined` without a `base`), its totals, the
 * files with a patch, and the size of the answer in bytes. `omitted` lists the
 * changes Code Storage sent no patch for, by size or file type: a review that
 * skips them, or a patch built from `files` alone, is incomplete.
 *
 * @category models
 * @since 0.2.0
 */
export interface Diff {
  readonly sha: string
  readonly baseSha: string | undefined
  readonly mergeBaseSha: string | undefined
  readonly stats: DiffStats
  readonly files: ReadonlyArray<FileDiff>
  readonly omitted: ReadonlyArray<ChangedFile>
  readonly bytesRead: number
}

/**
 * The calls, each failing with a {@link CodeStorageError}.
 *
 * - `createRepo`: creates a repository, mirroring `github` when given.
 *   Idempotent by name; a name that exists with another upstream fails with
 *   `conflict`.
 * - `deleteRepo`: permanently retires a repository. Success means deletion
 *   was accepted; physical cleanup is asynchronous. Missing and already-deleted
 *   repositories remain typed errors.
 * - `pullUpstream`: starts a sync from the upstream. While one runs, calls on
 *   the repository fail with `sync_in_progress`.
 * - `listFiles`, `readFile`, `listCommits`, `listBranches`, `listTags`:
 *   reads, as their options say.
 * - `createBranch`: creates a branch at the commit another ref names, with no
 *   clone and no push. A branch that exists fails with `conflict`, unless
 *   `force` moves it there.
 * - `readDiff`: what a ref changed since it split from another, or in its own
 *   commit, with no clone.
 *
 * @category services
 * @since 0.1.0
 */
export interface Client {
  readonly createRepo: (options: CreateRepoOptions) => Effect.Effect<CreatedRepo, CodeStorageError>
  /**
   * Permanently retires `repo` with only `repo:write` on that repository:
   * `DELETE /api/repos/<repo>`. Success means accepted, not physical cleanup
   * completed. `not_found`, `repository_not_found` and `repository_deleted`
   * remain typed errors; no failure is swallowed and the client never retries.
   *
   * @since 0.2.0
   */
  readonly deleteRepo: (repo: string) => Effect.Effect<void, CodeStorageError>
  readonly pullUpstream: (repo: string) => Effect.Effect<void, CodeStorageError>
  readonly listFiles: (repo: string, options?: ListFilesOptions) => Effect.Effect<FilesPage, CodeStorageError>
  readonly readFile: (repo: string, options: ReadFileOptions) => Effect.Effect<FileContents, CodeStorageError>
  /**
   * Stream original bytes without buffering a preview. Consume once or run
   * `release` if the bytes are unnecessary. The consumer controls its byte budget.
   */
  readonly streamFile: (repo: string, options: Omit<ReadFileOptions, "maxBytes">) => Effect.Effect<{
    readonly stream: Stream.Stream<Uint8Array, CodeStorageError>
    /** Cancel an unopened body. Repeated calls and calls after consumption starts are harmless. */
    readonly release: Effect.Effect<void>
    readonly blobSha: string | undefined
  }, CodeStorageError>
  readonly listCommits: (repo: string, options?: ListCommitsOptions) => Effect.Effect<CommitsPage, CodeStorageError>
  readonly listBranches: (repo: string, options?: ListBranchesOptions) => Effect.Effect<BranchesPage, CodeStorageError>
  readonly listTags: (repo: string, options?: ListRefsOptions) => Effect.Effect<TagsPage, CodeStorageError>
  /**
   * Creates `options.branch` at the commit `options.from` names, with a
   * `git:write` token for the repository: `POST /api/repos/<repo>/branches/create`.
   *
   * @since 0.2.0
   */
  readonly createBranch: (repo: string, options: CreateBranchOptions) => Effect.Effect<CreatedBranch, CodeStorageError>
  /**
   * Reads what `options.ref` changed, with a `git:read` token for the
   * repository: `GET /api/repos/<repo>/diff`. An answer over `maxBytes` fails
   * `too_large`, read no further than the cap, never a partial diff.
   *
   * @since 0.2.0
   */
  readonly readDiff: (repo: string, options: ReadDiffOptions) => Effect.Effect<Diff, CodeStorageError>
  /**
   * The repository's git remote for reading, with a `git:read` token as its
   * credential: `https://<org>.code.storage/<repo>.git` (on
   * {@link Credentials} `gitUrl` when set) and Basic `t:<token>`, five minutes
   * long. Hand it to `GitProxy.uploadPack` or `GitRemote.ref`; the token never
   * belongs in a URL or a guest. A malformed repository name is a defect, and
   * no token is signed for it.
   *
   * @since 0.2.0
   */
  readonly gitRemote: (repo: string, namespace?: RefNamespace) => Effect.Effect<GitRemote.Upstream>
}

/**
 * The counter every call updates once: `code_storage_requests`, by
 * `operation` and `outcome` (`ok`, `defect`, `interrupted`, or the failure's code).
 *
 * @category observability
 * @since 0.1.0
 */
export const requests: Metric.Counter<number> = Metric.counter("code_storage_requests", {
  description: "Code Storage calls, by operation and outcome",
  incremental: true
})

/**
 * The counter of response body bytes received: `code_storage_bytes_read`, by
 * `operation`. It counts every byte that arrived, including an error's body
 * and a body cut at its cap or broken off; a file refused by its declared size
 * counts nothing.
 *
 * @category observability
 * @since 0.1.0
 */
export const bytesRead: Metric.Counter<number> = Metric.counter("code_storage_bytes_read", {
  description: "Code Storage response body bytes received, by operation",
  incremental: true
})

/** How long each token lives. Code Storage refuses a restricted key's token past an hour. */
const tokenTtlSeconds = 300
/** The most a JSON answer may be: a 5,000-entry listing is about 1 MiB. */
const maxJsonBytes = 8 * 1024 * 1024
/** The most of an error body read for its code. */
const maxProblemBytes = 16 * 1024

const genericCodes: Readonly<Record<number, string>> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  408: "request_timeout",
  409: "conflict",
  412: "precondition_failed",
  413: "payload_too_large",
  422: "unprocessable_entity",
  429: "rate_limited",
  499: "request_canceled",
  500: "internal_error",
  501: "not_implemented",
  502: "bad_gateway",
  503: "service_unavailable",
  504: "gateway_timeout"
}

/**
 * The codes the docs list beyond the generic ones (code.storage/docs/api/overview,
 * 2026-10-19). Any other code is treated as its status's generic code.
 */
const specificCodes: ReadonlySet<string> = new Set([
  "repo_claim_missing",
  "repo_name_mismatch",
  "insufficient_scope",
  "hosting_not_enabled",
  "authentication_unavailable",
  "route_not_found",
  "repository_not_found",
  "branch_not_found",
  "ref_not_found",
  "credential_not_found",
  "deployment_not_found",
  "hosting_project_not_found",
  "repository_deleted",
  "repository_thawing",
  "sync_in_progress",
  "upstream_already_configured",
  "merge_conflict",
  "credential_exists",
  "deployment_project_name_in_use",
  "github_app_not_configured",
  "github_repository_inaccessible",
  "idempotency_key_reused"
])
const documentedCodes: ReadonlySet<string> = new Set([...specificCodes, ...Object.values(genericCodes)])

/**
 * The code for a failed answer: the server's when the docs list it; else the
 * status's generic code, keeping the server's as `unknownCode`. A status with
 * no generic code in the table takes the server's code, which the docs define
 * as that status's text in snake_case, or `http_<status>` without one.
 */
const classify = (status: number, sent: string | undefined): { code: string; unknownCode?: string } => {
  const generic = genericCodes[status]
  if (sent === undefined) return { code: generic ?? `http_${status}` }
  if (generic === undefined || documentedCodes.has(sent)) return { code: sent }
  return { code: generic, unknownCode: sent }
}

const ProblemJson = Schema.fromJsonString(Schema.Struct({ code: Schema.String }))
const decodeProblem = Schema.decodeUnknownOption(ProblemJson)

/** A code only when it looks like one: a stable identifier, never free text. */
const problemCode = (text: string): string | undefined =>
  Option.match(decodeProblem(text), {
    onNone: () => undefined,
    onSome: ({ code }) => (/^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : undefined)
  })

/** Parse the three HTTP date forms in UTC. Date.parse alone also accepts inputs like "-1" as dates. */
const httpDate = (text: string, now: number): number | undefined => {
  const parts = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d\d) ([A-Z][a-z]{2}) (\d{4}) (\d\d:\d\d:\d\d) GMT$/.exec(text)
    ?? /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d\d)-([A-Z][a-z]{2})-(\d\d) (\d\d:\d\d:\d\d) GMT$/
      .exec(text)
  const legacy = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Z][a-z]{2}) ( [1-9]|\d\d) (\d\d:\d\d:\d\d) (\d{4})$/.exec(text)
  if (parts === null && legacy === null) return undefined
  const [, weekday, day, month, year, time] = parts ?? ["", legacy![1], legacy![3], legacy![2], legacy![5], legacy![4]]
  const index = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(month!)
  const hour = Number(time!.slice(0, 2))
  const minute = Number(time!.slice(3, 5))
  const second = Number(time!.slice(6))
  if (index < 0 || hour > 23 || minute > 59 || second > 60) return undefined
  const stamp = new Date(0)
  let fullYear = Number(year)
  if (year!.length === 2) {
    // RFC 9110 §5.6.7 resolves obsolete two-digit years against a moving 50-year horizon.
    const limit = new Date(now)
    limit.setUTCFullYear(limit.getUTCFullYear() + 50)
    fullYear += Math.floor(limit.getUTCFullYear() / 100) * 100
    if (Date.UTC(fullYear, index, Number(day), hour, minute, second) > limit.getTime()) fullYear -= 100
  }
  stamp.setUTCFullYear(fullYear, index, Number(day))
  if (stamp.getUTCMonth() !== index) return undefined
  if (stamp.toUTCString().slice(0, 3) !== weekday!.slice(0, 3)) return undefined
  return stamp.setUTCHours(hour, minute, second)
}

/** Ignore malformed or unrepresentable delays so callers can apply their normal backoff. */
const retryAfterMillis = (value: string | undefined, now: number): number | undefined => {
  if (value === undefined) return undefined
  const text = value.trim()
  if (/^\d+$/.test(text)) {
    const millis = Number(text) * 1000
    return Number.isSafeInteger(millis) ? millis : undefined
  }
  const at = httpDate(text, now)
  return at === undefined ? undefined : Math.max(0, at - now)
}

const jsonDecoder = new TextDecoder("utf-8", { fatal: true })
const decoder = new TextDecoder()

/**
 * Whether a repository name can be put in a URL as itself: well-formed UTF-16,
 * and no `/`-separated segment that is empty, `.` or `..`. A URL parser drops
 * or resolves those segments, so the request would reach another repository's
 * route, or the collection's.
 */
const validRepo = (repo: string): boolean => {
  try {
    encodeURIComponent(repo)
  } catch {
    return false
  }
  return repo.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
}

const CreatedJson = Schema.fromJsonString(Schema.Struct({ repo_name: Schema.String }))
const FilesJson = Schema.fromJsonString(Schema.Struct({
  ref: Schema.String,
  paths: Schema.Array(Schema.String),
  entries: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String, mode: Schema.String })),
  has_more: Schema.Boolean,
  next_cursor: Schema.optional(Schema.String)
}))
const CommitsJson = Schema.fromJsonString(Schema.Struct({
  commits: Schema.Array(Schema.Struct({
    sha: Schema.String,
    parent_shas: Schema.Array(Schema.String),
    message: Schema.String,
    author_name: Schema.String,
    author_email: Schema.String,
    date: Schema.String
  })),
  has_more: Schema.Boolean,
  next_cursor: Schema.optional(Schema.String)
}))

const BranchesJson = Schema.fromJsonString(Schema.Struct({
  branches: Schema.Array(Schema.Struct({ name: Schema.String, head_sha: Schema.String, created_at: Schema.String })),
  has_more: Schema.Boolean,
  next_cursor: Schema.optional(Schema.String)
}))
const CreatedBranchJson = Schema.fromJsonString(Schema.Struct({
  target_branch: Schema.String,
  commit_sha: Schema.optional(Schema.String)
}))
const changedFileJson = {
  path: Schema.String,
  old_path: Schema.optional(Schema.String),
  state: Schema.String,
  bytes: Schema.Number
}
const DiffJson = Schema.fromJsonString(Schema.Struct({
  sha: Schema.String,
  base_sha: Schema.optional(Schema.String),
  merge_base_sha: Schema.optional(Schema.String),
  stats: Schema.Struct({ files: Schema.Number, additions: Schema.Number, deletions: Schema.Number }),
  files: Schema.Array(Schema.Struct({
    ...changedFileJson,
    raw: Schema.String,
    additions: Schema.Number,
    deletions: Schema.Number
  })),
  filtered_files: Schema.Array(Schema.Struct(changedFileJson))
}))
const TagsJson = Schema.fromJsonString(Schema.Struct({
  tags: Schema.Array(Schema.Struct({ name: Schema.String, sha: Schema.String })),
  has_more: Schema.Boolean,
  next_cursor: Schema.optional(Schema.String)
}))

/** Code Storage sends an empty string for a commit or path that doesn't apply. */
const present = (value: string | undefined): string | undefined => (value === "" ? undefined : value)

const changedFile = (file: {
  readonly path: string
  readonly old_path?: string | undefined
  readonly state: string
  readonly bytes: number
}): ChangedFile => ({ path: file.path, oldPath: present(file.old_path), state: file.state, size: file.bytes })

const make = (credentials: Credentials): Effect.Effect<Client, CodeStorageError, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const key = yield* Token.importKey(Redacted.value(credentials.key)).pipe(
      Effect.mapError(() => new CodeStorageError({ operation: "configure", code: "invalid_key" }))
    )
    const client = yield* HttpClient.HttpClient
    const base = (credentials.apiUrl ?? `https://api.${credentials.org}.code.storage`).replace(/\/+$/, "")
    const collection = `${base}/api/repos`
    /** A repository's route. `observe` has checked the name, so it is one path segment here. */
    const url = (repo: string, path = "") => `${collection}/${encodeURIComponent(repo)}${path}`

    /** A response's body, counted on {@link bytesRead} chunk by chunk as it arrives, read up to `maxBytes`. */
    const read = (operation: Operation, response: HttpClientResponse.HttpClientResponse, maxBytes: number) =>
      readAtMost(
        Stream.tap(
          response.stream,
          (chunk) => Metric.update(Metric.withAttributes(bytesRead, { operation }), chunk.length)
        ),
        maxBytes
      )

    const failure = (operation: Operation, response: HttpClientResponse.HttpClientResponse) =>
      Effect.gen(function*() {
        const body = yield* read(operation, response, maxProblemBytes).pipe(
          Effect.map(({ bytes, truncated }) => (truncated ? undefined : problemCode(decoder.decode(bytes)))),
          Effect.orElseSucceed(() => undefined)
        )
        const now = yield* Clock.currentTimeMillis
        return new CodeStorageError({
          operation,
          ...classify(response.status, body),
          status: response.status,
          retryAfterMillis: retryAfterMillis(response.headers["retry-after"], now)
        })
      })

    /**
     * Signs a token for `repo` with `scopes`, sends `request` with it, and fails on any status over 299. A redirect
     * is never followed, so the token reaches only the origin the host configured.
     */
    const send = (
      operation: Operation,
      repo: string,
      scopes: ReadonlyArray<Token.Scope>,
      request: HttpClientRequest.HttpClientRequest
    ) =>
      Effect.gen(function*() {
        const now = yield* Clock.currentTimeMillis
        const token = yield* Token.sign(key, {
          org: credentials.org,
          repo,
          scopes,
          issuedAt: Math.floor(now / 1000),
          ttlSeconds: tokenTtlSeconds
        })
        const response = yield* execute(client, HttpClientRequest.bearerToken(request, Redacted.make(token))).pipe(
          withoutRedirects,
          Effect.mapError(() => new CodeStorageError({ operation, code: "transport" }))
        )
        if (isRedirect(response.status)) {
          return yield* new CodeStorageError({ operation, code: "redirect", status: response.status })
        }
        if (response.status >= 300) return yield* Effect.flip(failure(operation, response))
        return response
      })

    /** A JSON answer, decoded by `schema`, and the size of its body in bytes. One over the cap fails with its code. */
    const readJson = <S extends Schema.Codec<unknown, string>>(
      operation: Operation,
      response: HttpClientResponse.HttpClientResponse,
      schema: S,
      cap: { readonly maxBytes: number; readonly code: string } = { maxBytes: maxJsonBytes, code: "invalid_response" }
    ): Effect.Effect<
      { readonly body: S["Type"]; readonly bytesRead: number },
      CodeStorageError,
      S["DecodingServices"]
    > =>
      read(operation, response, cap.maxBytes).pipe(
        Effect.mapError(() => new CodeStorageError({ operation, code: "transport", status: response.status })),
        Effect.flatMap(({ bytes, truncated }) =>
          truncated ?
            Effect.fail(new CodeStorageError({ operation, code: cap.code, status: response.status })) :
            Effect.try(() => jsonDecoder.decode(bytes)).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(schema)),
              Effect.map((body) => ({ body, bytesRead: bytes.length })),
              Effect.mapError(() =>
                new CodeStorageError({ operation, code: "invalid_response", status: response.status })
              )
            )
        )
      )

    const nextCursor = (
      operation: Operation,
      status: number,
      page: { readonly has_more: boolean; readonly next_cursor?: string | undefined }
    ) =>
      !page.has_more ?
        Effect.succeed(undefined) :
        page.next_cursor === undefined || page.next_cursor.length === 0 ?
        Effect.fail(new CodeStorageError({ operation, code: "invalid_response", status })) :
        Effect.succeed(page.next_cursor)

    /**
     * One span and one count per call; the span names only the repository. A malformed repository name fails
     * `invalid_argument` here, before a token is signed or a request sent.
     */
    const observe = <A>(operation: Operation, repo: string, effect: Effect.Effect<A, CodeStorageError, Scope.Scope>) =>
      Effect.suspend(() =>
        validRepo(repo) ? effect : Effect.fail(new CodeStorageError({ operation, code: "invalid_argument" }))
      ).pipe(
        Effect.scoped,
        Effect.onExit((exit) =>
          Metric.update(
            Metric.withAttributes(requests, {
              operation,
              outcome: Exit.isSuccess(exit) ?
                "ok" :
                Cause.hasDies(exit.cause) ?
                "defect" :
                Cause.hasInterrupts(exit.cause) ?
                "interrupted" :
                Option.match(Exit.findErrorOption(exit), { onNone: () => "defect", onSome: (error) => error.code })
            }),
            1
          )
        ),
        Effect.withSpan(`CodeStorage.${operation}`, { attributes: { "code_storage.repo": repo } })
      )

    const params = (entries: Record<string, string | number | boolean | undefined>) =>
      Object.fromEntries(
        Object.entries(entries).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)]]))
      )

    /** The default namespace sends false. Only an omitted namespace leaves the query parameter out. */
    const ephemeralParam = (namespace: RefNamespace | undefined) =>
      namespace === undefined ? undefined : namespace === "ephemeral"

    /** Both readers call this inside their effect, after validating the repository and any byte budget. */
    const getFile = (repo: string, options: Omit<ReadFileOptions, "maxBytes">) => {
      const request = HttpClientRequest.get(url(repo, "/file")).pipe(
        HttpClientRequest.setUrlParams(params({
          path: options.path,
          ref: options.ref,
          ephemeral: ephemeralParam(options.namespace)
        }))
      )
      return send("readFile", repo, ["git:read"], request)
    }

    const gitBase = (credentials.gitUrl ?? `https://${credentials.org}.code.storage`).replace(/\/+$/, "")

    return {
      gitRemote: (repo, namespace = "default") =>
        Effect.gen(function*() {
          // The type stays infallible, so a malformed name is a defect: no token is signed for it.
          if (!validRepo(repo)) return yield* Effect.die(new CodeStorageInvalidRepository())
          const now = yield* Clock.currentTimeMillis
          const token = yield* Token.sign(key, {
            org: credentials.org,
            repo,
            scopes: ["git:read"],
            issuedAt: Math.floor(now / 1000),
            ttlSeconds: tokenTtlSeconds
          })
          return {
            url: `${gitBase}/${repo.split("/").map(encodeURIComponent).join("/")}${
              namespace === "ephemeral" ? "+ephemeral" : ""
            }.git`,
            authorization: Redacted.make(`Basic ${btoa(`t:${token}`)}`)
          }
        }),

      createRepo: (options) =>
        observe(
          "createRepo",
          options.name,
          Effect.gen(function*() {
            const request = HttpClientRequest.post(collection).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                repo_name: options.name,
                ...(options.defaultBranch === undefined ? {} : { default_branch: options.defaultBranch }),
                ...(options.github === undefined ? {} : {
                  upstream: {
                    provider: "github",
                    owner: options.github.owner,
                    name: options.github.name,
                    access: "public"
                  }
                })
              })
            )
            const response = yield* send("createRepo", options.name, ["repo:write"], request)
            const { body } = yield* readJson("createRepo", response, CreatedJson)
            return { name: body.repo_name, created: response.status === 201 }
          })
        ),

      deleteRepo: (repo) =>
        observe(
          "deleteRepo",
          repo,
          Effect.suspend(() =>
            send("deleteRepo", repo, ["repo:write"], HttpClientRequest.delete(url(repo))).pipe(Effect.asVoid)
          )
        ),

      pullUpstream: (repo) =>
        observe(
          "pullUpstream",
          repo,
          Effect.suspend(() =>
            send("pullUpstream", repo, ["git:write"], HttpClientRequest.post(url(repo, "/upstream/pull"))).pipe(
              Effect.asVoid
            )
          )
        ),

      createBranch: (repo, options) =>
        observe(
          "createBranch",
          repo,
          Effect.gen(function*() {
            const request = HttpClientRequest.post(url(repo, "/branches/create")).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                base_ref: options.from,
                target_branch: options.branch,
                ...(options.fromNamespace === undefined
                  ? {}
                  : { base_is_ephemeral: options.fromNamespace === "ephemeral" }),
                ...(options.namespace === undefined ? {} : { target_is_ephemeral: options.namespace === "ephemeral" }),
                ...(options.force === true ? { force: true } : {})
              })
            )
            const response = yield* send("createBranch", repo, ["git:write"], request)
            const { body } = yield* readJson("createBranch", response, CreatedBranchJson)
            return { branch: body.target_branch, sha: body.commit_sha }
          })
        ),

      listFiles: (repo, options = {}) =>
        observe(
          "listFiles",
          repo,
          Effect.gen(function*() {
            const request = HttpClientRequest.get(url(repo, "/files")).pipe(
              HttpClientRequest.setUrlParams(params({
                ref: options.ref,
                ephemeral: ephemeralParam(options.namespace),
                path: options.path,
                recursive: options.recursive,
                cursor: options.cursor,
                limit: options.limit
              }))
            )
            const response = yield* send("listFiles", repo, ["git:read"], request)
            const { body: page, bytesRead } = yield* readJson("listFiles", response, FilesJson)
            return {
              ref: page.ref,
              paths: page.paths,
              entries: page.entries,
              nextCursor: yield* nextCursor("listFiles", response.status, page),
              bytesRead
            }
          })
        ),

      readFile: (repo, options) =>
        observe(
          "readFile",
          repo,
          Effect.gen(function*() {
            if (!isReadLimit(options.maxBytes)) {
              return yield* new CodeStorageError({ operation: "readFile", code: "invalid_argument" })
            }
            const response = yield* getFile(repo, options)
            // Fetch may decode the body while retaining the wire length. Only identity
            // lengths describe file bytes. In every case the stream enforces maxBytes.
            const encoding = response.headers["content-encoding"]?.trim().toLowerCase()
            const length = response.headers["content-length"] ?? ""
            const declared = (encoding === undefined || encoding === "identity") && /^\d+$/.test(length) ?
              Number(length) :
              Number.NaN
            if (declared > options.maxBytes) {
              return yield* new CodeStorageError({
                operation: "readFile",
                code: "too_large",
                status: response.status,
                size: declared
              })
            }
            const { bytes, truncated } = yield* read("readFile", response, options.maxBytes).pipe(
              Effect.mapError(() =>
                new CodeStorageError({ operation: "readFile", code: "transport", status: response.status })
              )
            )
            if (truncated) {
              return yield* new CodeStorageError({ operation: "readFile", code: "too_large", status: response.status })
            }
            return { bytes, blobSha: response.headers["x-blob-sha"] }
          })
        ),

      streamFile: (repo, options) =>
        observe(
          "readFile",
          repo,
          Effect.gen(function*() {
            const response = yield* openStream(getFile(repo, options))
            const closed = () =>
              new CodeStorageError({ operation: "readFile", code: "transport", status: response.status })
            const stream = response.stream.pipe(
              Stream.tap((chunk) =>
                Metric.update(Metric.withAttributes(bytesRead, { operation: "readFile" }), chunk.length)
              ),
              Stream.mapError(closed)
            )
            return {
              blobSha: response.headers["x-blob-sha"],
              ...ownBody(stream, response.release, closed)
            }
          })
        ),

      listCommits: (repo, options = {}) =>
        observe(
          "listCommits",
          repo,
          Effect.gen(function*() {
            const request = HttpClientRequest.get(url(repo, "/commits")).pipe(
              HttpClientRequest.setUrlParams(params({
                ref: options.ref,
                ephemeral: ephemeralParam(options.namespace),
                path: options.path,
                cursor: options.cursor,
                limit: options.limit
              }))
            )
            const response = yield* send("listCommits", repo, ["git:read"], request)
            const { body: page, bytesRead } = yield* readJson("listCommits", response, CommitsJson)
            return {
              commits: page.commits.map((commit) => ({
                sha: commit.sha,
                parentShas: commit.parent_shas,
                message: commit.message,
                authorName: commit.author_name,
                authorEmail: commit.author_email,
                date: commit.date
              })),
              nextCursor: yield* nextCursor("listCommits", response.status, page),
              bytesRead
            }
          })
        ),

      listBranches: (repo, options = {}) =>
        observe(
          "listBranches",
          repo,
          Effect.gen(function*() {
            const request = HttpClientRequest.get(url(repo, "/branches")).pipe(
              HttpClientRequest.setUrlParams(
                params({
                  cursor: options.cursor,
                  limit: options.limit,
                  ephemeral: ephemeralParam(options.namespace)
                })
              )
            )
            const response = yield* send("listBranches", repo, ["git:read"], request)
            const { body: page, bytesRead } = yield* readJson("listBranches", response, BranchesJson)
            return {
              branches: page.branches.map((branch) => ({
                name: branch.name,
                sha: branch.head_sha,
                createdAt: branch.created_at
              })),
              nextCursor: yield* nextCursor("listBranches", response.status, page),
              bytesRead
            }
          })
        ),

      readDiff: (repo, options) =>
        observe(
          "readDiff",
          repo,
          Effect.gen(function*() {
            const maxBytes = options.maxBytes ?? maxJsonBytes
            // An empty ref or base, or a namespace for no base, could answer with another diff than the one asked for.
            if (
              !isReadLimit(maxBytes) || options.ref === "" || options.base === "" ||
              (options.base === undefined && options.baseNamespace !== undefined)
            ) {
              return yield* new CodeStorageError({ operation: "readDiff", code: "invalid_argument" })
            }
            const request = HttpClientRequest.get(url(repo, "/diff")).pipe(
              HttpClientRequest.setUrlParams({
                ...params({
                  ref: options.ref,
                  ref_is_ephemeral: ephemeralParam(options.namespace),
                  base_ref: options.base,
                  base_is_ephemeral: ephemeralParam(options.baseNamespace),
                  git_apply_compatible: options.gitApply
                }),
                path: options.paths ?? []
              })
            )
            const response = yield* send("readDiff", repo, ["git:read"], request)
            const { body, bytesRead } = yield* readJson("readDiff", response, DiffJson, { maxBytes, code: "too_large" })
            const baseSha = present(body.base_sha)
            const mergeBaseSha = present(body.merge_base_sha)
            // Without both commits, the answer may be ref's own commit alone: not the diff asked for.
            if (options.base !== undefined && (baseSha === undefined || mergeBaseSha === undefined)) {
              return yield* new CodeStorageError({
                operation: "readDiff",
                code: "invalid_response",
                status: response.status
              })
            }
            return {
              sha: body.sha,
              baseSha,
              mergeBaseSha,
              stats: body.stats,
              files: body.files.map((file) => ({
                ...changedFile(file),
                patch: file.raw,
                additions: file.additions,
                deletions: file.deletions
              })),
              omitted: body.filtered_files.map(changedFile),
              bytesRead
            }
          })
        ),

      listTags: (repo, options = {}) =>
        observe(
          "listTags",
          repo,
          Effect.gen(function*() {
            const request = HttpClientRequest.get(url(repo, "/tags")).pipe(
              HttpClientRequest.setUrlParams(params({ cursor: options.cursor, limit: options.limit }))
            )
            const response = yield* send("listTags", repo, ["git:read"], request)
            const { body: page, bytesRead } = yield* readJson("listTags", response, TagsJson)
            return {
              tags: page.tags.map((tag) => ({ name: tag.name, sha: tag.sha })),
              nextCursor: yield* nextCursor("listTags", response.status, page),
              bytesRead
            }
          })
        )
    } satisfies Client
  })

/**
 * The Code Storage client, as a service.
 *
 * @category services
 * @since 0.1.0
 */
export class CodeStorage extends Context.Service<CodeStorage, Client>()("@smthrs/effect-code-storage/CodeStorage") {
  /**
   * Provides the client for `credentials`, over the host's `HttpClient`. The
   * key is imported once, here; a key that doesn't import fails the layer
   * with `invalid_key`.
   *
   * @category layers
   * @since 0.1.0
   */
  static readonly layer = (
    credentials: Credentials
  ): Layer.Layer<CodeStorage, CodeStorageError, HttpClient.HttpClient> => Layer.effect(CodeStorage, make(credentials))

  /**
   * Provides the client for the credentials {@link config} reads.
   *
   * @category layers
   * @since 0.1.0
   */
  static readonly layerConfig: Layer.Layer<
    CodeStorage,
    CodeStorageError | Config.ConfigError,
    HttpClient.HttpClient
  > = Layer.unwrap(Effect.gen(function*() {
    return CodeStorage.layer(yield* config)
  }))
}
