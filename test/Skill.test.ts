import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"

// The install path, the skill and the offline example are documentation that must stay true. `@smthrs/effect-code-storage`
// 0.1.0 was documented as a registry install while the registry answered 404; these checks hold the README and the
// skill to the tarball the build really makes and to the example's real output.

const root = fileURLToPath(new URL("../", import.meta.url))
const read = (path: string) => readFileSync(`${root}${path}`, "utf8")
const manifest = JSON.parse(read("package.json")) as {
  name: string
  version: string
  engines: { node: string }
  packageManager: string
  files: ReadonlyArray<string>
  peerDependencies: Record<string, string>
}
const tarball = `artifacts/${manifest.name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`
const example = read("examples/offline-head.ts")
const expected = "{\"sha\":\"d0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9\",\"branch\":\"main\"}"
const readme = read("README.md")
const skill = read("skills/effect-code-storage/SKILL.md")

/** Every fenced block of `language` in a Markdown text. */
const blocks = (markdown: string, language: string) =>
  [...markdown.matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, "gm"))].map((match) => match[1]!)

describe("install path, skill and offline example", () => {
  test("the offline example runs as written and prints the fixture's HEAD", () => {
    const stdout = execFileSync(process.execPath, ["examples/offline-head.ts"], { cwd: root, encoding: "utf8" })
    expect(stdout).toBe(`${expected}\n`)
  })

  test("the example needs no credential, environment or real host", () => {
    expect(example).not.toMatch(/process\.env|CODE_STORAGE_|PRIVATE KEY|authorization|CodeStorage\b/i)
    expect([...example.matchAll(/https?:\/\/[^\s"'`/]+/g)].map((match) => match[0])).toEqual(["https://git.invalid"])
  })

  test("the skill's frontmatter names the skill after its directory and describes it", () => {
    expect(readdirSync(`${root}skills`)).toEqual(["effect-code-storage"])
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? ""
    const fields = Object.fromEntries(
      frontmatter.split("\n").map((
        line
      ) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()])
    )
    expect(Object.keys(fields)).toEqual(["name", "description"])
    expect(fields.name).toBe("effect-code-storage")
    expect(fields.description!.length).toBeGreaterThan(80)
    expect(fields.description!.length).toBeLessThanOrEqual(1024)
    expect(fields.description).toContain(manifest.name)
  })

  test("the skill carries the example verbatim, and both documents state its real output", () => {
    expect(blocks(skill, "ts")).toEqual([example])
    expect(skill).toContain(expected)
    expect(readme).toContain(expected)
    expect(readme).toContain("examples/offline-head.ts")
    expect(readme).toContain("skills/effect-code-storage/SKILL.md")
  })

  test("the README and the skill install the packed tarball by path, never a registry version", () => {
    for (const document of [readme, skill]) {
      const specs = [...document.matchAll(/"@smthrs\/effect-code-storage": "([^"]+)"/g)].map((match) => match[1]!)
      expect(specs.length).toBeGreaterThan(0)
      for (const spec of specs) {
        expect(spec.startsWith("file:")).toBe(true)
        expect(spec.endsWith(tarball)).toBe(true)
      }
      expect(document).toContain(`"effect": "${manifest.peerDependencies.effect}"`)
      expect(document).toContain("pnpm build")
      expect(document).toContain("node tools/packed-consumer.mjs")
      expect(document).not.toMatch(/(?:npm|pnpm|yarn|bun) (?:install|add|i) @smthrs\/effect-code-storage/)
    }
  })

  test("both install guides use the package's Node minimum and pnpm pin", () => {
    for (const document of [readme, skill]) {
      expect(document).toContain(`Node ${manifest.engines.node.replace(/^>=/, "")} or later`)
      expect(document).toContain(manifest.packageManager.replace("@", " "))
    }
  })

  test("npm receives an explicit local tarball path in the release workflow", () => {
    const workflow = read(".github/workflows/release.yml")
    // A bare artifacts/name.tgz is a GitHub shorthand in npm, even when the file exists.
    expect(workflow).toContain("archives=(./artifacts/smthrs-\"$PACKAGE\"-*.tgz)")
    expect(workflow).toContain("npm publish \"${archives[0]}\" --access public --provenance")
  })

  test("the package ships the skill and the example", () => {
    expect(manifest.files).toContain("skills/")
    expect(manifest.files).toContain("examples/")
  })
})
