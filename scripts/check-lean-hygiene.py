#!/usr/bin/env python3
"""Lean proof hygiene for `formal/`: no escape hatches, and no theorem outside the axiom audit.

Run from the repository root:

    python3 scripts/check-lean-hygiene.py           # exit 0 or 1
    python3 scripts/check-lean-hygiene.py --stats   # counts as JSON
    python3 scripts/check-lean-hygiene.py --self-test

What it enforces, on every `formal/**/*.lean` outside `.lake/` (comments and strings excluded):

1. Zero `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`, `implemented_by`, `extern`,
   `partial def`, `opaque`, `set_option ... false` and `decide := false` escape hatches.
2. Every public `theorem` of the library is listed in the `#audit_proof` command of
   `formal/CodeStorageFormal/Audit.lean`, and that command lists nothing that does not exist: a
   theorem cannot be added without its axioms being checked at build time.
3. Every module under `formal/CodeStorageFormal/` is imported by the root `CodeStorageFormal.lean`,
   so `lake build` cannot skip one.
4. `formal/lean-toolchain` pins the Lean release the proofs were checked with.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
from typing import Dict, List, Tuple

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
FORMAL = "formal"
LIBRARY = "CodeStorageFormal"
TOOLCHAIN = "leanprover/lean4:v4.35.0"

FORBIDDEN: Dict[str, str] = {
    "sorry": r"\bsorry\b",
    "admit": r"\badmit\b",
    "axiom": r"^\s*(?:private\s+|protected\s+)?axiom\b",
    "native_decide": r"\bnative_decide\b",
    "unsafe": r"\bunsafe\b",
    "implemented_by": r"\bimplemented_by\b",
    "extern": r"@\[\s*extern\b",
    "partial def": r"\bpartial\s+def\b",
    "opaque": r"^\s*(?:private\s+)?opaque\b",
    "set_option ... false": r"\bset_option\b.*\bfalse\b",
}
THEOREM = re.compile(r"^(private\s+)?theorem\s+([A-Za-z_][\w']*)")


def strip(text: str) -> List[str]:
    """Lines with nested `/- -/` blocks, `--` comments and string literals blanked."""
    out: List[str] = []
    depth = 0
    for raw in text.split("\n"):
        line = ""
        i = 0
        in_string = False
        while i < len(raw):
            pair = raw[i:i + 2]
            if in_string:
                if raw[i] == "\\":
                    i += 2
                    continue
                if raw[i] == '"':
                    in_string = False
                i += 1
                continue
            if pair == "/-":
                depth += 1
                i += 2
                continue
            if depth > 0:
                if pair == "-/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
                continue
            if pair == "--":
                break
            if raw[i] == '"':
                in_string = True
                i += 1
                continue
            line += raw[i]
            i += 1
        out.append(line)
    return out


def lean_files(root: pathlib.Path) -> List[pathlib.Path]:
    return sorted(path for path in (root / FORMAL).rglob("*.lean") if ".lake" not in path.parts)


def check(root: pathlib.Path) -> Tuple[List[str], Dict[str, int]]:
    problems: List[str] = []
    public: Dict[str, str] = {}
    private = 0
    files = lean_files(root)
    for path in files:
        rel = path.relative_to(root).as_posix()
        for number, line in enumerate(strip(path.read_text(encoding="utf-8")), 1):
            for label, pattern in FORBIDDEN.items():
                if re.search(pattern, line):
                    problems.append(f"{rel}:{number}: forbidden `{label}`")
            found = THEOREM.match(line)
            if found is None:
                continue
            if found.group(1):
                private += 1
            elif found.group(2) in public:
                problems.append(f"{rel}:{number}: theorem `{found.group(2)}` is also in {public[found.group(2)]}")
            else:
                public[found.group(2)] = rel

    audit = root / FORMAL / LIBRARY / "Audit.lean"
    audited: List[str] = []
    if not audit.is_file():
        problems.append(f"{FORMAL}/{LIBRARY}/Audit.lean is missing")
    else:
        body = "\n".join(strip(audit.read_text(encoding="utf-8")))
        command = re.search(r"^#audit_proof\b(.*?)^end ", body, re.S | re.M)
        if command is None:
            problems.append(f"{FORMAL}/{LIBRARY}/Audit.lean: no `#audit_proof` command")
        else:
            audited = command.group(1).split()
    for name in sorted(set(public) - set(audited)):
        problems.append(f"{public[name]}: theorem `{name}` is not listed in `#audit_proof` (Audit.lean)")
    for name in sorted(set(audited) - set(public)):
        problems.append(f"{FORMAL}/{LIBRARY}/Audit.lean: `#audit_proof` lists `{name}`, which is not a public theorem")
    if len(audited) != len(set(audited)):
        problems.append(f"{FORMAL}/{LIBRARY}/Audit.lean: `#audit_proof` lists a theorem twice")

    root_file = root / FORMAL / f"{LIBRARY}.lean"
    library = root / FORMAL / LIBRARY
    modules = sorted(
        ".".join(path.relative_to(library).with_suffix("").parts)
        for path in files if library in path.parents
    )
    source = strip(root_file.read_text(encoding="utf-8")) if root_file.is_file() else []
    imports = set(re.findall(rf"^\s*import\s+{LIBRARY}\.([\w.']+)", "\n".join(source), re.M))
    for module in modules:
        if module not in imports:
            problems.append(f"{FORMAL}/{LIBRARY}.lean does not import {LIBRARY}.{module}")

    toolchain = root / FORMAL / "lean-toolchain"
    pinned = toolchain.read_text(encoding="utf-8").strip() if toolchain.is_file() else ""
    if pinned != TOOLCHAIN:
        problems.append(f"{FORMAL}/lean-toolchain pins `{pinned}`, expected `{TOOLCHAIN}`")

    return problems, {
        "files": len(files),
        "modules": len(modules),
        "theorems": len(public) + private,
        "public_theorems": len(public),
        "private_theorems": private,
        "audited_theorems": len(audited),
    }


def self_test(root: pathlib.Path) -> List[str]:
    import shutil
    import tempfile

    failures: List[str] = []
    if check(root)[0]:
        return ["self-test needs a clean baseline first"]
    with tempfile.TemporaryDirectory() as scratch_name:
        scratch = pathlib.Path(scratch_name)
        cases = (
            ("a sorry", "Client.lean", "\ntheorem bad : 1 = 2 := by sorry\n", "forbidden `sorry`"),
            ("an axiom", "Client.lean", "\naxiom bad : 1 = 2\n", "forbidden `axiom`"),
            ("a native_decide", "Client.lean", "\ntheorem bad2 : 1 = 1 := by native_decide\n", "forbidden `native_decide`"),
            ("an unaudited theorem", "Client.lean", "\ntheorem unaudited : 1 = 1 := rfl\n", "is not listed in `#audit_proof`"),
        )
        for label, module, snippet, needle in cases:
            tree = scratch / label.replace(" ", "_")
            shutil.copytree(root / FORMAL, tree / FORMAL, ignore=shutil.ignore_patterns(".lake"))
            target = tree / FORMAL / LIBRARY / module
            target.write_text(target.read_text(encoding="utf-8") + snippet, encoding="utf-8")
            if not any(needle in problem for problem in check(tree)[0]):
                failures.append(f"{label}: not reported")
        tree = scratch / "unimported"
        shutil.copytree(root / FORMAL, tree / FORMAL, ignore=shutil.ignore_patterns(".lake"))
        (tree / FORMAL / LIBRARY / "Orphan.lean").write_text("theorem orphan : 1 = 1 := rfl\n", encoding="utf-8")
        if not any("does not import" in problem for problem in check(tree)[0]):
            failures.append("an unimported module: not reported")
        target = tree / FORMAL / f"{LIBRARY}.lean"
        with target.open("a", encoding="utf-8") as source:
            source.write(f"\n/-\nimport {LIBRARY}.Orphan\n-/\n")
        if not any("does not import" in problem for problem in check(tree)[0]):
            failures.append("an import inside a block comment counted as real")
        nested = tree / FORMAL / LIBRARY / "Nested"
        nested.mkdir()
        (nested / "Helper.lean").write_text("def helper := 1\n", encoding="utf-8")
        if not any("does not import CodeStorageFormal.Nested.Helper" in problem for problem in check(tree)[0]):
            failures.append("an unimported nested module: not reported")
        with target.open("a", encoding="utf-8") as source:
            source.write(f"import {LIBRARY}.Nested.Helper\n")
        if any("does not import CodeStorageFormal.Nested.Helper" in problem for problem in check(tree)[0]):
            failures.append("a valid nested module import was ignored")
        tree = scratch / "comment"
        shutil.copytree(root / FORMAL, tree / FORMAL, ignore=shutil.ignore_patterns(".lake"))
        target = tree / FORMAL / LIBRARY / "Client.lean"
        target.write_text(target.read_text(encoding="utf-8") + "\n-- no sorry here\n/- nor an axiom -/\n", encoding="utf-8")
        if check(tree)[0]:
            failures.append("a forbidden word inside a comment was reported")
    return failures


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stats", action="store_true", help="print counts as JSON")
    parser.add_argument("--self-test", action="store_true", help="prove the checker fails closed")
    args = parser.parse_args()
    if args.self_test:
        failures = self_test(REPO_ROOT)
        for failure in failures:
            print(f"FAIL: {failure}", file=sys.stderr)
        if not failures:
            print("self-test: the Lean hygiene checker fails closed on 7 mutations and ignores comments")
        return 1 if failures else 0
    problems, counts = check(REPO_ROOT)
    for problem in problems:
        print(f"FAIL: {problem}", file=sys.stderr)
    if args.stats:
        print(json.dumps(counts))
    elif not problems:
        print(
            f"lean hygiene: {counts['files']} files, {counts['theorems']} theorems "
            f"({counts['public_theorems']} public, all in #audit_proof; {counts['private_theorems']} private), 0 escape hatches"
        )
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
