import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { gzipSync } from "node:zlib"
import { expect, test, vi } from "vitest"
import { GitProxy } from "../src/index.ts"
import { httpClient, telemetry } from "./fixtures.ts"

// What the proxy stops reading. A pack is billed by the byte and a guest is untrusted, so a transfer nobody wants must
// end at its source. Every body here is finite: a proxy that reads on fails an assertion instead of hanging.

const UPSTREAM = { url: "https://acme.code.storage/o/n.git" }
const PACK_URL = "http://forge.smithers.internal/o/n/git-upload-pack"
const CHUNKS = 64
const tip = "a".repeat(40)
const pkt = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line

/** A body of `chunks` that says how many were pulled, and whether its reader cancelled it. */
const source = (chunks: ReadonlyArray<Uint8Array<ArrayBuffer>>) => {
  const state = { pulled: 0, cancelled: false }
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull: (controller) => {
      if (state.pulled === chunks.length) return controller.close()
      controller.enqueue(chunks[state.pulled++]!)
    },
    cancel: () => {
      state.cancelled = true
    }
  })
  return { state, body }
}

const split = (bytes: Uint8Array, count: number) => {
  const size = Math.ceil(bytes.length / count)
  return Array.from({ length: count }, (_, index) => new Uint8Array(bytes.subarray(index * size, (index + 1) * size)))
}

test("a guest that disconnects mid-pack cancels the upstream's transfer, counted once as broken", async () => {
  const recorded = telemetry()
  const pack = source(Array.from({ length: CHUNKS }, () => new Uint8Array(1024)))
  const response = await Effect.runPromise(recorded.provide(
    GitProxy.uploadPack(
      HttpServerRequest.fromWeb(new Request(PACK_URL, { method: "POST", body: "0000" })),
      UPSTREAM
    ).pipe(Effect.provide(httpClient(async () => new Response(pack.body))))
  ))
  const reader = HttpServerResponse.toWeb(response).body!.getReader()
  expect((await reader.read()).value).toHaveLength(1024)
  await reader.cancel()

  await vi.waitFor(() => expect(pack.state.cancelled).toBe(true))
  expect(pack.state.pulled).toBeLessThan(CHUNKS / 2)
  await vi.waitFor(() => expect(recorded.logs).toHaveLength(1))
  expect(recorded.count(GitProxy.requests, { service: "upload-pack", outcome: "broken" })).toBe(1)
  expect(recorded.count(GitProxy.requests, { service: "upload-pack", outcome: "ok" })).toBe(0)
})

// 64 MiB of valid wants, 64 times the cap: plain, and as a gzip bomb that is itself well under the cap.
const wants = new TextEncoder().encode(pkt(`want ${tip}\n`).repeat(Math.ceil(CHUNKS * 1024 * 1024 / 50)))
const bomb = gzipSync(wants)

test.each([["plain", wants, {}], ["gzip", bomb, { "content-encoding": "gzip" }]] as const)(
  "an oversized %s negotiation is refused at the cap, leaving the rest of the guest's body unread",
  async (_, bytes, headers) => {
    const guest = source(split(bytes, CHUNKS))
    const protocols: Array<string | null> = []
    const response = await Effect.runPromise(
      GitProxy.uploadPack(
        HttpServerRequest.fromWeb(
          new Request(PACK_URL, { method: "POST", body: guest.body, headers, duplex: "half" } as RequestInit)
        ),
        UPSTREAM,
        "conversation"
      ).pipe(Effect.provide(httpClient(async (input, init) => {
        protocols.push(new Request(input, init).headers.get("git-protocol"))
        return new Response(pkt(`${tip} refs/heads/conversation\n`) + "0000", {
          headers: { "content-type": "application/x-git-upload-pack-result" }
        })
      })))
    )
    expect(response.status).toBe(403)
    // Only the proxy's own ls-refs read reached the upstream.
    expect(protocols).toEqual(["version=2"])
    await vi.waitFor(() => expect(guest.state.cancelled).toBe(true))
    expect(guest.state.pulled).toBeLessThan(CHUNKS / 2)
  }
)
