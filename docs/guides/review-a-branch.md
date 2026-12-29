# Review a branch

`client.readDiff(repo, { ref, base })` answers what a branch changed since it
split from another, with no clone:

```ts
const review = Effect.gen(function*() {
  const client = yield* CodeStorage.CodeStorage
  const diff = yield* client.readDiff("github/octocat/spoon-knife", {
    ref: "conversation",
    namespace: "ephemeral",
    base: "main"
  })
  for (const file of diff.files) console.log(file.state, file.path, file.patch)
  for (const file of diff.omitted) console.log("no patch:", file.state, file.path)
})
```

- The diff starts at the merge base, as `git diff main...conversation` does, so
  commits that landed on `main` since are not in it. Leave `base` out to read
  the ref's own commit against its parent.
- Read `omitted` too. Code Storage sends no patch for a file it filters by size
  or type, and `files` alone doesn't show that it changed.
- `gitApply: true` makes the patches, joined in order, fit `git apply` on the
  merge base, `diff.mergeBaseSha`. Without it whitespace changes may be
  suppressed, so set it when a change of indentation matters.
- An answer over `maxBytes` (default 8 MiB of JSON) fails `too_large`. Narrow it
  with `paths`, or raise the cap. An empty `paths` is no filter.
