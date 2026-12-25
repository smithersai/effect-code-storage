import { Effect, Layer, Redacted } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { beforeAll, describe, expect, test } from "vitest"
import { CodeStorage } from "../src/index.ts"
import { codeStorage, decodeClaims, httpClient, keyPair, ORG } from "./fixtures.ts"

// A host builds the client once and keeps it for days, while each token lives five minutes. The provider refuses a
// token by its own clock, so these suites move the time and check every token against it.

/** 2026-01-02T03:04:05.999Z: the last millisecond of a second, so rounding up would date a token in the future. */
const START = 1_767_323_045_999
const START_SECONDS = 1_767_323_045

let pem: string
let publicKey: CryptoKey

beforeAll(async () => {
  ;({ pem, publicKey } = await keyPair())
})

/** The scripted service with one repository, refusing any token that isn't valid at the scripted time. */
const harness = () => {
  const service = codeStorage(publicKey)
  service.repos.set("r", {
    defaultBranch: "main",
    syncing: 0,
    files: { x: new Uint8Array([1]) },
    commits: [],
    branches: [{ name: "main", head_sha: "a".repeat(40), created_at: "2026-01-01T00:00:00Z" }],
    tags: []
  })
  let now = START
  const setTime = (millis: number) =>
    Effect.suspend(() => {
      now = millis
      return TestClock.setTime(millis)
    })
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const claims = decodeClaims(request.headers.get("authorization")!.slice("Bearer ".length))
    if (claims.iat * 1000 > now || claims.exp * 1000 <= now) {
      return Response.json({ code: "unauthorized" }, { status: 401 })
    }
    // The scripted service has no delete route: it answers as the provider does, accepted.
    if (request.method === "DELETE") service.faults.push(new Response(null, { status: 202 }))
    return service.fetch(request)
  }
  /** Runs `f` with one client, built once at {@link START}. */
  const run = <A, E>(f: (client: CodeStorage.Client) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      setTime(START).pipe(
        Effect.andThen(
          CodeStorage.CodeStorage.use(f).pipe(
            Effect.provide(
              CodeStorage.CodeStorage.layer({ org: ORG, key: Redacted.make(pem) }).pipe(
                Layer.provide(httpClient(fetch))
              )
            )
          )
        ),
        Effect.provide(TestClock.layer())
      )
    )
  return { service, setTime, run }
}

const calls: ReadonlyArray<
  readonly [string, (client: CodeStorage.Client) => Effect.Effect<unknown, CodeStorage.CodeStorageError>]
> = [
  ["createRepo", (client) => client.createRepo({ name: "r" })],
  ["deleteRepo", (client) => client.deleteRepo("r")],
  ["pullUpstream", (client) => client.pullUpstream("r")],
  ["createBranch", (client) => client.createBranch("r", { branch: "b", from: "main", force: true })],
  ["listFiles", (client) => client.listFiles("r")],
  ["readFile", (client) => client.readFile("r", { path: "x", maxBytes: 1 })],
  ["streamFile", (client) => client.streamFile("r", { path: "x" })],
  ["listCommits", (client) => client.listCommits("r")],
  ["listBranches", (client) => client.listBranches("r")],
  ["listTags", (client) => client.listTags("r")]
]

describe("token lifetime", () => {
  test.each(calls)("%s signs a token valid now, each time it runs, however old the client is", async (_, call) => {
    const h = harness()
    await h.run((client) => {
      // One Effect value run twice, as a host's schedule or retry would.
      const effect = call(client)
      return effect.pipe(
        Effect.andThen(h.setTime(START + 24 * 60 * 60 * 1000)),
        Effect.andThen(effect)
      )
    })
    expect(h.service.seen.map(({ claims }) => [claims?.iat, claims?.exp])).toEqual([
      [START_SECONDS, START_SECONDS + 300],
      [START_SECONDS + 86_400, START_SECONDS + 86_700]
    ])
  })

  test("a retry after a Retry-After longer than a token's life carries a new token", async () => {
    const h = harness()
    h.service.faults.push(Response.json({ code: "rate_limited" }, { status: 429, headers: { "retry-after": "600" } }))
    const page = await h.run((client) =>
      client.listFiles("r").pipe(
        Effect.tapError((error) => h.setTime(START + error.retryAfterMillis!)),
        Effect.retry({ times: 1, while: CodeStorage.isTransient })
      )
    )
    expect(page.paths).toEqual(["x"])
    expect(h.service.seen.map(({ claims }) => claims?.iat)).toEqual([START_SECONDS, START_SECONDS + 600])
  })

  test("gitRemote signs its credential when it runs, so a later clone never gets an expired one", async () => {
    const h = harness()
    const upstreams = await h.run((client) => {
      const remote = client.gitRemote("r")
      return Effect.all([remote, h.setTime(START + 600_000).pipe(Effect.andThen(remote))])
    })
    const lifetimes = upstreams.map(({ authorization }) => {
      const basic = atob(Redacted.value(authorization!).slice("Basic ".length))
      const { iat, exp } = decodeClaims(basic.slice("t:".length))
      return [iat, exp]
    })
    expect(lifetimes).toEqual([
      [START_SECONDS, START_SECONDS + 300],
      [START_SECONDS + 600, START_SECONDS + 900]
    ])
  })
})
