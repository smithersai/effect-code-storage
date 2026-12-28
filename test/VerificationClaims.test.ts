import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test } from "vitest"

// The verification script, the benchmark and the fuzz titles must claim only what they really checked.

const root = fileURLToPath(new URL("../", import.meta.url))
const auditGate = "#audit_proof rejects the planted theorem"
const scratch: Array<string> = []

afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** Runs the real script in a scratch tree with stubbed tools; the planted Lean build fails with `plantedLog`. */
const verifyAll = (plantedLog: string) => {
  const tree = mkdtempSync(join(tmpdir(), "verify-all-"))
  scratch.push(tree)
  const bin = join(tree, "bin")
  for (const directory of ["bin", "scripts", "formal/CodeStorageFormal", "src/internal", "verify/smt"]) {
    mkdirSync(join(tree, directory), { recursive: true })
  }
  copyFileSync(join(root, "scripts/verify-all.sh"), join(tree, "scripts/verify-all.sh"))
  writeFileSync(join(tree, "src/internal/bounded.ts"), "")
  const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  for (const name of ["node", "pnpm", "lean", "z3"]) stub(name, "exit 0")
  // Only the real tree has `scripts` beside `formal`, so only the planted copy fails.
  stub("lake", "[ -d ../scripts ] && exit 0\nprintf '%s\\n' \"$PLANTED_LOG\"\nexit 1")
  // The script checks pins three times: mutated source, restored source, mutated pin. Only the second passes.
  stub(
    "python3",
    "case \"$*\" in *--check-pins*) echo x >>\"$STUB_STATE\"; [ $(wc -l <\"$STUB_STATE\") -eq 2 ];; esac"
  )
  const result = spawnSync("bash", [join(tree, "scripts/verify-all.sh")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PLANTED_LOG: plantedLog,
      STUB_STATE: join(tree, "pin-checks")
    }
  })
  const failed = result.stdout.split("\n").filter((line) => line.startsWith("GATE FAIL"))
  return { status: result.status, stdout: result.stdout, failed }
}

describe("verification claims", () => {
  test("a planted build that fails for an unrelated reason fails the audit gate", () => {
    const { failed, status, stdout } = verifyAll("error: disk full")
    expect(failed).toEqual([`GATE FAIL: ${auditGate} (exit 1)`])
    expect(stdout).toContain("SOME GATES FAILED")
    expect(status).toBe(1)
  })

  test("a planted build that the axiom audit rejects passes every gate", () => {
    const { failed, status, stdout } = verifyAll("error: planted_unsound depends on a non-standard axiom")
    expect(failed).toEqual([])
    expect(stdout).toContain(`GATE PASS: ${auditGate}`)
    expect(stdout).toContain("ALL GATES PASS")
    expect(status).toBe(0)
  })

  test("the benchmark does not call a sample taken after the parity gate cold", () => {
    const result = spawnSync(process.execPath, ["bench/run.ts", "--smoke"], { cwd: root, encoding: "utf8" })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("first (us)")
    expect(result.stdout).not.toContain("cold (us)")
    expect(readFileSync(join(root, "README.md"), "utf8")).toMatch(/^\| Benchmark +\| First \|/m)
  }, 60_000)

  test("adversarial fuzz titles state the configured case count", () => {
    const source = readFileSync(join(root, "test/ScopedGitAdversarial.fuzz.test.ts"), "utf8")
    const titles = [...source.matchAll(/^(?:describe| {2}it)\((.*)$/gm)].map((match) => match[1]!)
    expect(titles).toHaveLength(5)
    for (const title of titles) expect(title).toContain("${cases}")
  })
})
