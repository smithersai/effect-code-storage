#!/usr/bin/env python3
"""Enforce complete, up-to-date safety audit coverage in SAFETY.md.

Run from the repository root:

    python3 scripts/check-safety-audit.py             # exit 0 or 1
    python3 scripts/check-safety-audit.py --stats     # coverage and proof-tier summary
    python3 scripts/check-safety-audit.py --dump-json # machine-readable scan output
    python3 scripts/check-safety-audit.py --self-test # prove the linter fails closed

What this linter enforces
-------------------------
1. Every production TypeScript file under `src/` is lexically scanned (comments excluded).
2. Every safety-relevant operation is extracted and grouped by `(file, scope)` with an exact
   sorted operation-count signature such as `cred:2, net:1`. The operation classes are the
   package's trust boundaries:

     net        an outbound HTTP request is built or sent
     cred       a signing key, token or Authorization value is read, made or attached
     redirect   redirect following is switched off, or a redirect status is refused
     read       a response or request body is read, bounded or streamed
     alloc      bytes are allocated or copied
     decode     untrusted bytes or text are decoded or parsed
     match      untrusted text is tested against a pattern
     url        caller input is put into a URL or a URL is parsed
     error      an error or defect that leaves the package is constructed
     telemetry  a span, log line or metric is written
     catch      a thrown exception is caught

3. Every scanned `(file, scope)` must appear in `SAFETY.md` between
   `<!-- SAFETY_AUDIT_REGISTRY_START -->` and `<!-- SAFETY_AUDIT_REGISTRY_END -->` with:
     - an exact matching operation signature (adding ONE request, decode or credential read to
       an existing function fails CI),
     - no stale and no duplicate entries,
     - an `[ARG]` safety argument of at least 40 characters that is not a placeholder,
     - a `[TEST]` or `[FUZZ]` proof, and
     - an existing on-disk path for every `[FV]`, `[FUZZ]` and `[TEST]` artifact it cites.
4. The counts in the `SAFETY_AUDIT_STATS` comment of `SAFETY.md` equal the scan's.
5. Zero-tolerance bans in `src/`: module-level mutable state (`let`/`var`), `eval`, `new Function`,
   `console.`, `process.`, `debugger`, `Math.random`, `as any`, `@ts-ignore`, `@ts-expect-error`
   and `node:` imports.
"""

from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import tempfile
from typing import Dict, List, Optional, Sequence, Tuple

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
SAFETY_FILE = "SAFETY.md"
SCAN_DIR = "src"

REGISTRY_START = "<!-- SAFETY_AUDIT_REGISTRY_START -->"
REGISTRY_END = "<!-- SAFETY_AUDIT_REGISTRY_END -->"
STATS_PATTERN = re.compile(r"<!-- SAFETY_AUDIT_STATS: ([^>]*?) -->")

MODULE_SCOPE = "<module>"
MIN_ARGUMENT_CHARS = 40
PLACEHOLDERS = ("todo", "tbd", "fixme", "placeholder", "lorem", "xxx")

# Operation classes: name -> patterns over comment-free source lines.
OPERATIONS: Dict[str, Tuple[str, ...]] = {
    "net": (r"\bclient\.execute\(", r"\bHttpClient\.withScope\(client\)\.execute\(", r"\bHttpClientRequest\.(?:get|post|put|del|delete|patch|head)\("),
    "cred": (
        r"\bRedacted\.(?:value|make)\(",
        r"\bbearerToken\(",
        r"\bToken\.(?:sign|importKey)\(",
        r"\bcrypto\.subtle\.\w+\(",
        r"\bbtoa\(",
        r"[\"']authorization[\"']",
        r"\bwithCredential\(",
    ),
    "redirect": (r"\bwithoutRedirects\b(?!\s*=)", r"\bisRedirect\((?!status: number)", r"redirect: \"manual\""),
    "read": (
        r"\breadAtMost\((?!\s*$)",
        r"\breadPackets\((?!\s*$)",
        r"\bStream\.runForEachWhile\(",
        r"\bHttpBody\.stream\(",
        r"\bHttpServerResponse\.stream\(",
        r"\bDecompressionStream\(",
    ),
    "alloc": (r"\bnew Uint8Array\(", r"(?<![.\w])concat\((?!chunks: )", r"\.set\("),
    "decode": (
        r"\.decode\(",
        r"\bdecodeUnknown(?:Effect|Option)\(",
        r"\bdecodeProblem\(",
        r"\bNumber\.parseInt\(",
        r"\bDate\.parse\(",
        r"(?<![.\w])Number\(",
        r"\bString\.fromCharCode\(",
        r"\bheaderLength\((?!bytes: )",
    ),
    "match": (r"\.test\(", r"\.exec\("),
    "url": (r"\bencodeURIComponent\b", r"\bnew URL\(", r"\bURL\.canParse\(", r"\bsetUrlParams?\("),
    "error": (
        r"\bnew CodeStorageError\(",
        r"\bnew GitRemoteError\(",
        r"\bnew CodeStorageInvalidRepository\(",
        r"\bEffect\.die\(",
        r"\bnew RangeError\(",
    ),
    "telemetry": (
        r"\bMetric\.update\(",
        r"\bEffect\.withSpan\(",
        r"\bEffect\.annotateCurrentSpan\(",
        r"\bEffect\.annotateLogs\(",
        r"\bEffect\.logWithLevel\(",
    ),
    "catch": (r"\bcatch\b",),
}

# Zero-tolerance bans: message -> pattern over comment-free source lines.
BANS: Dict[str, str] = {
    "eval": r"(?<![.\w])eval\(",
    "new Function": r"\bnew Function\(",
    "console": r"(?<![.\w])console\.",
    "process": r"(?<![.\w\"'])process\.",
    "debugger": r"^\s*debugger\b",
    "Math.random": r"\bMath\.random\(",
    "as any": r"\bas any\b",
    "ts-ignore": r"@ts-(?:ignore|expect-error)",
    "node: import": r"from [\"']node:",
}

SCOPE_CLOSERS = ("}", ")", "]", ">")
TOP_LEVEL = re.compile(r"^(?:export )?(?:const|let|var|class|function|interface|type) (\w+)")
# A nested binding is a scope when it binds a function: `const name = (` or `const name = <A>(`, with `=>` on
# the line or the parameter list continuing onto the next.
NESTED_FUNCTION = re.compile(r"^(\s+)(?:const|let) (\w+) = (?:<.*>)?\((?:.*=>.*|.*\(|)$")
MEMBER_FUNCTION = re.compile(r"^(\s+)(\w+): \(.*\) =>\s*$")
MODULE_STATE = re.compile(r"^(?:export )?(?:let|var) ")

# ---------------------------------------------------------------------------
# Scanning
# ---------------------------------------------------------------------------


def strip_comments(text: str) -> List[str]:
    """Source lines with comments blanked; line numbers are preserved."""
    out: List[str] = []
    in_block = False
    for raw in text.split("\n"):
        line = raw
        if in_block:
            end = line.find("*/")
            if end < 0:
                out.append("")
                continue
            line = " " * (end + 2) + line[end + 2:]
            in_block = False
        while True:
            start = line.find("/*")
            if start < 0 or _in_string(line, start):
                break
            end = line.find("*/", start + 2)
            if end < 0:
                line = line[:start]
                in_block = True
                break
            line = line[:start] + " " * (end + 2 - start) + line[end + 2:]
        cut = _line_comment(line)
        if cut >= 0:
            line = line[:cut]
        out.append(line.rstrip())
    return out


def _in_string(line: str, index: int) -> bool:
    quote: Optional[str] = None
    i = 0
    while i < index:
        ch = line[i]
        if quote is None:
            if ch in "\"'`":
                quote = ch
        elif ch == "\\":
            i += 1
        elif ch == quote:
            quote = None
        i += 1
    return quote is not None


def _line_comment(line: str) -> int:
    start = 0
    while True:
        index = line.find("//", start)
        if index < 0:
            return -1
        # A regex literal such as /^https?:\/\// is not a comment: a comment follows whitespace or starts the line.
        if not _in_string(line, index) and (index == 0 or line[index - 1] in " \t"):
            return index
        start = index + 2


def scan_file(text: str) -> Tuple[Dict[str, collections.Counter], List[str]]:
    """Operations per scope, and ban violations, for one source file."""
    scopes: Dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    violations: List[str] = []
    stack: List[Tuple[int, str]] = []
    in_import = False
    for number, line in enumerate(strip_comments(text), 1):
        if line.strip() == "":
            continue
        # An import names a symbol without using it; only the ban on `node:` modules applies to it.
        if in_import or line.startswith("import "):
            in_import = " from " not in line
            if re.search(BANS["node: import"], line):
                violations.append(f"line {number}: banned `node: import`")
            continue
        indent = len(line) - len(line.lstrip(" \t"))
        closer = line.lstrip().startswith(SCOPE_CLOSERS)
        while stack and (indent < stack[-1][0] or (indent == stack[-1][0] and not closer)):
            stack.pop()
        if indent == 0:
            top = TOP_LEVEL.match(line)
            if top is not None:
                stack = [(0, top.group(1))]
            if MODULE_STATE.match(line):
                violations.append(f"line {number}: module-level mutable state (`let`/`var`)")
        elif stack:
            nested = NESTED_FUNCTION.match(line)
            member = MEMBER_FUNCTION.match(line)
            if nested is not None:
                stack.append((indent, nested.group(2)))
            elif member is not None:
                stack.append((indent, member.group(2)))
        scope = ".".join(name for _, name in stack) if stack else MODULE_SCOPE
        for operation, patterns in OPERATIONS.items():
            hits = sum(len(re.findall(pattern, line)) for pattern in patterns)
            if hits:
                scopes[scope][operation] += hits
        for label, pattern in BANS.items():
            if re.search(pattern, line):
                violations.append(f"line {number}: banned `{label}`")
    return scopes, violations


def signature(counter: collections.Counter) -> str:
    return ", ".join(f"{name}:{count}" for name, count in sorted(counter.items()))


def scan_repo(root: pathlib.Path) -> Tuple[Dict[Tuple[str, str], str], List[str], int]:
    """(file, scope) -> signature for every production file; ban violations; files scanned."""
    entries: Dict[Tuple[str, str], str] = {}
    violations: List[str] = []
    files = sorted((root / SCAN_DIR).rglob("*.ts"))
    for path in files:
        rel = path.relative_to(root).as_posix()
        scopes, bad = scan_file(path.read_text(encoding="utf-8"))
        for scope, counter in scopes.items():
            entries[(rel, scope)] = signature(counter)
        violations.extend(f"{rel}: {message}" for message in bad)
    return entries, violations, len(files)


# ---------------------------------------------------------------------------
# SAFETY.md registry
# ---------------------------------------------------------------------------

FILE_HEADING = re.compile(r"^### `([^`]+)`\s*$")
ENTRY = re.compile(r"^- \*\*`([^`]+)`\*\* — `([^`]*)` — (.*)$")
TIER = re.compile(r"\[(FV|FUZZ|TEST|ARG)\]")
CITED_PATH = re.compile(r"`([\w./-]+\.(?:lean|smt2|ts|py|mjs|md|json|yml))`")


class RegistryEntry:
    def __init__(self, file: str, scope: str, sig: str, body: str, line: int) -> None:
        self.file = file
        self.scope = scope
        self.signature = sig
        self.body = body
        self.line = line

    def tiers(self) -> Dict[str, str]:
        """Text following each tier tag, up to the next tag."""
        parts = TIER.split(self.body)
        return {parts[i]: parts[i + 1] for i in range(1, len(parts) - 1, 2)}


def parse_registry(text: str) -> Tuple[List[RegistryEntry], List[str]]:
    problems: List[str] = []
    if text.count(REGISTRY_START) != 1 or text.count(REGISTRY_END) != 1:
        return [], [f"{SAFETY_FILE}: expected exactly one {REGISTRY_START} and one {REGISTRY_END}"]
    before, rest = text.split(REGISTRY_START)
    body, _ = rest.split(REGISTRY_END)
    first_line = before.count("\n") + 1
    entries: List[RegistryEntry] = []
    current: Optional[str] = None
    for offset, line in enumerate(body.split("\n")):
        heading = FILE_HEADING.match(line)
        if heading is not None:
            current = heading.group(1)
            continue
        if not line.startswith("- "):
            continue
        entry = ENTRY.match(line)
        if entry is None:
            problems.append(f"{SAFETY_FILE}:{first_line + offset}: registry line is not an entry: {line[:60]}")
        elif current is None:
            problems.append(f"{SAFETY_FILE}:{first_line + offset}: entry before any `### `file`` heading")
        else:
            entries.append(RegistryEntry(current, entry.group(1), entry.group(2), entry.group(3), first_line + offset))
    return entries, problems


def tier_counts(entries: Sequence[RegistryEntry]) -> Dict[str, int]:
    counts = {"FV": 0, "FUZZ": 0, "TEST": 0, "ARG": 0}
    for entry in entries:
        for tier in entry.tiers():
            counts[tier] += 1
    return counts


def stats(scanned: Dict[Tuple[str, str], str], files: int, entries: Sequence[RegistryEntry]) -> Dict[str, int]:
    operations = sum(int(part.split(":")[1]) for sig in scanned.values() for part in sig.split(", "))
    tiers = tier_counts(entries)
    return {
        "files": files,
        "scopes": len(scanned),
        "operations": operations,
        "fv": tiers["FV"],
        "fuzz": tiers["FUZZ"],
        "test": tiers["TEST"],
        "arg": tiers["ARG"],
    }


def render_stats(values: Dict[str, int]) -> str:
    return " ".join(f"{key}={value}" for key, value in values.items())


def check(root: pathlib.Path) -> Tuple[List[str], Dict[str, int]]:
    """Every drift between `src/` and SAFETY.md, as messages. Empty means zero drift."""
    scanned, problems, files = scan_repo(root)
    safety = root / SAFETY_FILE
    if not safety.is_file():
        return problems + [f"{SAFETY_FILE} is missing"], stats(scanned, files, [])
    text = safety.read_text(encoding="utf-8")
    entries, parse_problems = parse_registry(text)
    problems += parse_problems

    seen: Dict[Tuple[str, str], RegistryEntry] = {}
    for entry in entries:
        key = (entry.file, entry.scope)
        where = f"{SAFETY_FILE}:{entry.line}: {entry.file} `{entry.scope}`"
        if key in seen:
            problems.append(f"{where}: duplicate entry (first at line {seen[key].line})")
            continue
        seen[key] = entry
        if key not in scanned:
            problems.append(f"{where}: stale entry; the scan finds no such scope with safety operations")
            continue
        if entry.signature != scanned[key]:
            problems.append(f"{where}: signature drift: audited `{entry.signature}`, source has `{scanned[key]}`")
        tiers = entry.tiers()
        argument = tiers.get("ARG", "").strip()
        if len(argument) < MIN_ARGUMENT_CHARS or any(word in argument.lower() for word in PLACEHOLDERS):
            problems.append(f"{where}: [ARG] must be a real safety argument of at least {MIN_ARGUMENT_CHARS} characters")
        if "TEST" not in tiers and "FUZZ" not in tiers:
            problems.append(f"{where}: needs a [TEST] or [FUZZ] proof")
        for tier in ("FV", "FUZZ", "TEST"):
            if tier not in tiers:
                continue
            cited = CITED_PATH.findall(tiers[tier])
            if not cited:
                problems.append(f"{where}: [{tier}] cites no artifact path")
            for path in cited:
                if not (root / path).is_file():
                    problems.append(f"{where}: [{tier}] cites `{path}`, which does not exist")
    for key in sorted(set(scanned) - set(seen)):
        problems.append(f"{key[0]} `{key[1]}`: unaudited scope with operations `{scanned[key]}`; add it to {SAFETY_FILE}")

    actual = stats(scanned, files, list(seen.values()))
    declared = STATS_PATTERN.findall(text)
    if len(declared) != 1:
        problems.append(f"{SAFETY_FILE}: expected exactly one `<!-- SAFETY_AUDIT_STATS: ... -->` comment")
    elif declared[0].strip() != render_stats(actual):
        problems.append(f"{SAFETY_FILE}: stats drift: declares `{declared[0].strip()}`, scan gives `{render_stats(actual)}`")
    return problems, actual


# ---------------------------------------------------------------------------
# Self-test: the linter must fail closed
# ---------------------------------------------------------------------------


def self_test(root: pathlib.Path) -> List[str]:
    """Break a scratch copy of the tree in each way the linter guards against; each must be reported."""
    import shutil

    failures: List[str] = []
    baseline, _ = check(root)
    if baseline:
        return ["self-test needs a clean baseline first: " + baseline[0]]
    with tempfile.TemporaryDirectory() as scratch_name:
        scratch = pathlib.Path(scratch_name)

        def fresh() -> pathlib.Path:
            if (scratch / "tree").exists():
                shutil.rmtree(scratch / "tree")
            tree = scratch / "tree"
            tree.mkdir()
            shutil.copytree(root / SCAN_DIR, tree / SCAN_DIR)
            shutil.copy(root / SAFETY_FILE, tree / SAFETY_FILE)
            for entry in parse_registry((root / SAFETY_FILE).read_text(encoding="utf-8"))[0]:
                for path in CITED_PATH.findall(entry.body):
                    target = tree / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.touch()
            return tree

        def expect(label: str, tree: pathlib.Path, needle: str) -> None:
            problems, _ = check(tree)
            if not any(needle in problem for problem in problems):
                failures.append(f"{label}: not reported (got {problems[:2] or 'no problems'})")

        if check(fresh())[0]:
            failures.append("the scratch copy is not clean before any mutation")

        tree = fresh()
        source = tree / SCAN_DIR / "internal" / "redirects.ts"
        source.write_text(
            source.read_text(encoding="utf-8")
            + "\nexport const leak = (key: string): string => btoa(key)\n", encoding="utf-8"
        )
        expect("a new scope with a credential operation", tree, "unaudited scope")

        tree = fresh()
        source = tree / SCAN_DIR / "internal" / "responseScope.ts"
        text = source.read_text(encoding="utf-8")
        scoped = "HttpClient.withScope(client).execute(request)"
        source.write_text(text.replace(scoped, f"({scoped}, {scoped})"), encoding="utf-8")
        expect("a second scoped HTTP request", tree, "signature drift")

        tree = fresh()
        source = tree / SCAN_DIR / "internal" / "bounded.ts"
        text = source.read_text(encoding="utf-8")
        marker = "  const bytes = new Uint8Array(size)\n"
        if text.count(marker) != 1:
            failures.append("self-test anchor missing in bounded.ts")
        source.write_text(text.replace(marker, marker + "  const spare = new Uint8Array(size)\n"), encoding="utf-8")
        expect("one more allocation in an audited scope", tree, "signature drift")

        tree = fresh()
        safety = tree / SAFETY_FILE
        lines = safety.read_text(encoding="utf-8").split("\n")
        index = next(i for i, line in enumerate(lines) if ENTRY.match(line))
        removed = lines.pop(index)
        safety.write_text("\n".join(lines), encoding="utf-8")
        expect("a deleted registry entry", tree, "unaudited scope")

        tree = fresh()
        safety = tree / SAFETY_FILE
        lines = safety.read_text(encoding="utf-8").split("\n")
        lines.insert(index, removed)
        safety.write_text("\n".join(lines), encoding="utf-8")
        expect("a duplicated registry entry", tree, "duplicate entry")

        tree = fresh()
        safety = tree / SAFETY_FILE
        lines = safety.read_text(encoding="utf-8").split("\n")
        lines.insert(index, removed.replace("**`", "**`gone", 1))
        safety.write_text("\n".join(lines), encoding="utf-8")
        expect("a stale registry entry", tree, "stale entry")

        tree = fresh()
        safety = tree / SAFETY_FILE
        lines = safety.read_text(encoding="utf-8").split("\n")
        lines[index] = re.sub(r"\[ARG\].*$", "[ARG] TODO", lines[index])
        safety.write_text("\n".join(lines), encoding="utf-8")
        expect("a placeholder argument", tree, "[ARG] must be")

        tree = fresh()
        safety = tree / SAFETY_FILE
        text = safety.read_text(encoding="utf-8")
        cited = CITED_PATH.findall(removed)
        if not cited:
            failures.append("self-test: the first registry entry cites no artifact")
        else:
            (tree / cited[0]).unlink()
            expect("a cited artifact that does not exist", tree, "does not exist")

        tree = fresh()
        safety = tree / SAFETY_FILE
        text = safety.read_text(encoding="utf-8")
        safety.write_text(STATS_PATTERN.sub("<!-- SAFETY_AUDIT_STATS: files=0 -->", text), encoding="utf-8")
        expect("wrong stats", tree, "stats drift")

        for label, snippet in (
            ("module-level mutable state", "\nlet cache = 0\n"),
            ("a console call", "\nexport const noisy = (): void => console.log(1)\n"),
            ("a Node built-in import", "\nimport * as Fs from \"node:fs\"\n"),
            ("an `as any` cast", "\nexport const loose = (value: unknown): string => value as any\n"),
        ):
            tree = fresh()
            source = tree / SCAN_DIR / "internal" / "redirects.ts"
            source.write_text(source.read_text(encoding="utf-8") + snippet, encoding="utf-8")
            expect(label, tree, "banned" if "mutable" not in label else "module-level mutable state")

        tree = fresh()
        (tree / SAFETY_FILE).unlink()
        expect("a missing SAFETY.md", tree, "is missing")
    return failures


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stats", action="store_true", help="print coverage and proof-tier counts")
    parser.add_argument("--dump-json", action="store_true", help="print the scan as JSON and exit")
    parser.add_argument("--self-test", action="store_true", help="prove the linter fails closed")
    args = parser.parse_args()

    if args.dump_json:
        scanned, violations, files = scan_repo(REPO_ROOT)
        print(json.dumps({
            "files": files,
            "violations": violations,
            "scopes": [{"file": f, "scope": s, "signature": sig} for (f, s), sig in sorted(scanned.items())],
        }, indent=2))
        return 0
    if args.self_test:
        failures = self_test(REPO_ROOT)
        for failure in failures:
            print(f"FAIL: {failure}", file=sys.stderr)
        if not failures:
            print("self-test: the safety audit linter fails closed on 14 mutations")
        return 1 if failures else 0

    problems, actual = check(REPO_ROOT)
    for problem in problems:
        print(f"FAIL: {problem}", file=sys.stderr)
    if args.stats or not problems:
        print(f"safety audit: {render_stats(actual)}")
    if problems:
        print(f"safety audit: {len(problems)} drift failure(s)", file=sys.stderr)
        return 1
    print("safety audit: 0 drift")
    return 0


if __name__ == "__main__":
    sys.exit(main())
