// Uphill metrics for @smthrs/effect-code-storage. Each category is one invocation:
//
//   node .agents/uphill/metrics/quality.mjs <verification|safety|testing|footprint|documentation>
//
// It appends metric lines to $UPHILL_METRICS: `<metric> <value>`, `<metric> <item> <value>` or
// `<metric> <item> pass|fail note "<why>"`. Dependency-free; runs from the repository root.
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, normalize } from "node:path"

const out = process.env.UPHILL_METRICS
if (!out) {
  console.error("UPHILL_METRICS is not set")
  process.exit(1)
}
const lines = []
const quote = (text) => JSON.stringify(text)
const verdict = (metric, item, ok, note) =>
  lines.push(`${metric} ${item} ${ok ? "pass" : `fail note ${quote(note)}`}`)

/** Every file under `dir` whose name matches, sorted, skipping build output. */
const walk = (dir, matches) => {
  if (!existsSync(dir)) return []
  const found = []
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name === ".lake" || name === "dist" || name === ".git") continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) found.push(...walk(path, matches))
    else if (matches(name)) found.push(path)
  }
  return found
}

/** A script's exit status and the first line it wrote to stderr. */
const run = (command, args) => {
  try {
    execFileSync(command, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" })
    return { ok: true, note: "" }
  } catch (error) {
    const stderr = String(error.stderr ?? error.message ?? "")
    return { ok: false, note: stderr.split("\n").find((line) => line.trim() !== "")?.slice(0, 160) ?? "failed" }
  }
}

const json = (command, args) => JSON.parse(execFileSync(command, args, { encoding: "utf8" }))

const category = process.argv[2]

if (category === "verification") {
  const hygiene = run("python3", ["scripts/check-lean-hygiene.py"])
  verdict("lean-hygiene", "formal", hygiene.ok, hygiene.note)
  const lean = json("python3", ["scripts/check-lean-hygiene.py", "--stats"])
  lines.push(`lean-theorems ${lean.theorems}`)
  lines.push(`lean-modules ${lean.modules}`)
  const smt = json("python3", ["verify/smt/run_smt_suite.py", "--stats"])
  lines.push(`smt-proofs ${smt.theorems}`)
  lines.push(`smt-source-pins ${smt.source_pins}`)
  const pins = run("python3", ["verify/smt/run_smt_suite.py", "--check-pins"])
  verdict("smt-pin-drift", "verify/smt/model_pins.json", pins.ok, pins.note)
}

if (category === "safety") {
  const audit = run("python3", ["scripts/check-safety-audit.py"])
  verdict("safety-audit-drift", "SAFETY.md", audit.ok, audit.note)
  const registry = readFileSync("SAFETY.md", "utf8").split("<!-- SAFETY_AUDIT_REGISTRY_START -->")[1] ?? ""
  const entries = registry.split("\n").filter((line) => line.startsWith("- **`"))
  const proved = entries.filter((line) => line.includes("[FV]")).length
  lines.push(`fv-backed-scopes ${entries.length === 0 ? 0 : Math.round((proved * 1000) / entries.length) / 10}`)
  for (const file of walk("src", (name) => name.endsWith(".ts"))) {
    const text = readFileSync(file, "utf8")
    const builtin = /from ["']node:|require\(["']node:/.exec(text)
    verdict("no-node-builtins", file, builtin === null, "imports a Node built-in; src/ must run in browsers and Workers")
    const state = /^(?:export )?(?:let|var) /m.exec(text)
    verdict("no-module-state", file, state === null, "module-level `let`/`var`: shared mutable state")
  }
}

if (category === "testing") {
  const tests = walk("test", (name) => name.endsWith(".test.ts"))
  const fuzz = tests.filter((file) => file.endsWith(".fuzz.test.ts"))
  const properties = fuzz.reduce((count, file) => count + (readFileSync(file, "utf8").match(/^\s*it\(/gm) ?? []).length, 0)
  lines.push(`fuzz-properties ${properties}`)
  const count = (files) => files.reduce((total, file) => total + readFileSync(file, "utf8").split("\n").length, 0)
  const sources = walk("src", (name) => name.endsWith(".ts"))
  lines.push(`test-to-source-ratio ${Math.round((count(tests) * 100) / count(sources)) / 100}`)
  const config = readFileSync("vitest.config.ts", "utf8")
  const full = /thresholds: \{ branches: 100, functions: 100, lines: 100, statements: 100 \}/.test(config)
  verdict("coverage-threshold", "vitest.config.ts", full, "the 100% coverage threshold on src/ was lowered")
  const skipped = tests.filter((test) => /\b(?:it|test|describe)\.(?:skip|only|todo)\(/.test(readFileSync(test, "utf8")))
  verdict("no-skipped-tests", "test", skipped.length === 0, `skip/only/todo in ${skipped.join(", ")}`)
}

if (category === "footprint") {
  for (const file of walk("src", (name) => name.endsWith(".ts"))) {
    lines.push(`file-lines ${file} ${readFileSync(file, "utf8").split("\n").length}`)
  }
}

if (category === "documentation") {
  const docs = [...walk("docs", (name) => name.endsWith(".md")), "README.md", "SAFETY.md", "AGENTS.md", "CHANGELOG.md"]
  for (const file of docs.filter((path) => existsSync(path))) {
    const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "")
    const broken = []
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target)) continue
      const path = normalize(join(dirname(file), target.split("#")[0]))
      if (!existsSync(path)) broken.push(target)
    }
    verdict("broken-links", file, broken.length === 0, `broken link: ${broken.slice(0, 3).join(", ")}`)
  }
}

appendFileSync(out, lines.join("\n") + (lines.length > 0 ? "\n" : ""))
