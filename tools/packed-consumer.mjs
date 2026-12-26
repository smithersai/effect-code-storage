import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const root = process.cwd()
const destination = resolve(process.argv[2] ?? "artifacts")
mkdirSync(destination, { recursive: true })
const consumer = mkdtempSync(join(tmpdir(), "effect-packed-consumer-"))
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit" })
const dependencies = {}
try {
  for (const directory of ["."]) {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
    run("pnpm", ["pack", "--pack-destination", destination], directory)
    Object.assign(dependencies, manifest.peerDependencies)
    dependencies[manifest.name] = pathToFileURL(join(destination, manifest.name.replace("@", "").replace("/", "-") + "-" + manifest.version + ".tgz")).href
  }
  const packageManager = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).packageManager
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "packed-consumer", private: true, packageManager, dependencies }))
  const workspace = "packages: []\n"
  writeFileSync(join(consumer, "pnpm-workspace.yaml"), workspace)
  run("pnpm", ["install", "--ignore-scripts", "--no-frozen-lockfile"], consumer)
  const checks = [
    "const fs = await load(\"node:fs\");",
    "const path = await load(\"node:path\");",
    "const pkg = \"@smthrs/effect-code-storage\";",
    "const dir = path.join(process.cwd(), \"node_modules\", pkg);",
    "const raw = fs.readFileSync(path.join(dir, \"package.json\"), \"utf8\");",
    "if (raw.includes(\"workspace:\")) throw Error(`Unresolved workspace protocol in ${pkg}`);",
    "const manifest = JSON.parse(raw);",
    "const rootExport = manifest.exports?.[\".\"];",
    "if (!rootExport?.import?.types || !rootExport?.require?.types) throw Error(`Missing per-format types in ${pkg}`);",
    "for (const rel of [rootExport.import.types, rootExport.import.default, rootExport.require.types, rootExport.require.default]) {",
    "  if (!fs.existsSync(path.join(dir, rel))) throw Error(`Missing packed artifact ${pkg}/${rel}`);",
    "}",
    "const {GitRemote} = await load(pkg);",
    "if (typeof GitRemote.head !== \"function\" || GitRemote.head(\"https://example.com/repo\") === undefined) throw Error(\"Invalid Code Storage package exports\")"
  ].join(" ")
  for (const mode of ["module", "commonjs"]) {
    const load = mode === "module" ? "(s) => import(s)" : "(s) => require(s)"
    run(process.execPath, ["--input-type=" + mode, "-e", "const load = " + load + "; (async () => {" + checks + "})().catch(e => { console.error(e); process.exitCode = 1 })"], consumer)
  }
  copyFileSync(join(root, "tools/consumer-http.mjs"), join(consumer, "consumer-http.mjs"))
  run(process.execPath, ["--test", "consumer-http.mjs"], consumer)
  // The documented offline example, run against the tarball as a consumer would: no network, account or key.
  // `.mts` because this consumer's manifest declares no module type.
  copyFileSync(join(root, "examples", "offline-head.ts"), join(consumer, "offline-head.mts"))
  const printed = execFileSync(process.execPath, ["offline-head.mts"], { cwd: consumer, encoding: "utf8" })
  const expected = JSON.stringify({ sha: "d0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9", branch: "main" }) + "\n"
  if (printed !== expected) throw Error(`The offline example printed ${JSON.stringify(printed)}`)
  for (const shipped of ["examples/offline-head.ts", "skills/effect-code-storage/SKILL.md"]) {
    readFileSync(join(consumer, "node_modules", "@smthrs", "effect-code-storage", shipped))
  }
} finally {
  rmSync(consumer, { recursive: true, force: true })
}
