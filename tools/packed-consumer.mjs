import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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
  const checks = "const {GitRemote} = await load(\"@smthrs/effect-code-storage\"); if (typeof GitRemote.head !== \"function\" || GitRemote.head(\"https://example.com/repo\") === undefined) throw Error(\"Invalid Code Storage package exports\")"
  for (const mode of ["module", "commonjs"]) {
    const load = mode === "module" ? "(s) => import(s)" : "(s) => require(s)"
    run(process.execPath, ["--input-type=" + mode, "-e", "const load = " + load + "; (async () => {" + checks + "})().catch(e => { console.error(e); process.exitCode = 1 })"], consumer)
  }
} finally {
  rmSync(consumer, { recursive: true, force: true })
}
