#!/usr/bin/env python3
"""
`@smthrs/effect-code-storage` standalone SMT-LIB2 verification suite.

Each theorem below models one production function (or a few that work together) and is rendered
to three self-contained, human-readable files:

    verify/smt/proofs/<name>.smt2              hypotheses + NEGATED claim      expected `unsat`
    verify/smt/proofs/vacuity/<name>.smt2      hypotheses only                 expected `sat`
    verify/smt/proofs/sensitivity/<name>.smt2  a deliberately broken variant   expected `sat`

`unsat` means no counterexample exists over the whole input space. The vacuity file proves the
hypotheses are not contradictory (a contradictory set would make any claim vacuously `unsat`).
The sensitivity file re-asks the question with one guard removed or one bound tightened, and the
solver must find a counterexample: it shows the query can fail, and which guard carries the proof.

Replay any proof by hand:

    z3 verify/smt/proofs/pkt_header_roundtrip_bv.smt2

Model drift guard: the TypeScript source text of every modeled declaration is hashed and compared
with `verify/smt/model_pins.json`. A changed declaration fails the suite until a human re-reviews
the model and runs `--update-pins`. A missing, extra or unreadable pin also fails, and so does a
committed `.smt2` file that differs from what this script renders. The default run writes nothing.

    python3 verify/smt/run_smt_suite.py               # check pins, check rendered files, solve
    python3 verify/smt/run_smt_suite.py --check-pins  # pins and rendered files only, no solver
    python3 verify/smt/run_smt_suite.py --emit        # rewrite the .smt2 files
    python3 verify/smt/run_smt_suite.py --update-pins # re-pin after reviewing a source change
    python3 verify/smt/run_smt_suite.py --self-test   # prove the drift guard fails closed
    python3 verify/smt/run_smt_suite.py --stats       # counts as JSON

Dependencies: Python 3 standard library and `z3` on PATH.
"""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROOFS = HERE / "proofs"
PINS_FILE = HERE / "model_pins.json"

BOUNDED = "src/internal/bounded.ts"
SCOPED = "src/internal/scopedGit.ts"
REDIRECTS = "src/internal/redirects.ts"
TOKEN = "src/internal/token.ts"
CODE_STORAGE = "src/CodeStorage.ts"
GIT_REMOTE = "src/GitRemote.ts"
GIT_PROXY = "src/GitProxy.ts"

# ---------------------------------------------------------------------------
# TypeScript source extraction (read-only)
# ---------------------------------------------------------------------------

_CLOSERS = ("}", ")", "]")


def read_source(rel: str, root: Path = REPO) -> str:
    return (root / rel).read_text(encoding="utf-8")


def extract_span(text: str, symbol: str, where: str = "") -> Tuple[int, str]:
    """Return (1-based line, text) of the one declaration of `symbol`.

    A declaration starts on the line `[export ][const |let ]<symbol> =` or `<symbol>:` (an object
    member). It runs until the next non-blank line indented no deeper than it that does not start
    with a closing bracket, which is where the formatter (`dprint`) puts the next declaration.
    """
    pattern = re.compile(r"^([ \t]*)(?:export )?(?:const |let )?" + re.escape(symbol) + r"\b\s*(?::(?!:)|=(?!=))")
    lines = text.split("\n")
    starts = [i for i, line in enumerate(lines) if pattern.match(line)]
    if len(starts) > 1:
        # An object member or schema field may share the name; the `const`/`let` binding is the declaration.
        starts = [i for i in starts if re.match(r"^[ \t]*(?:export )?(?:const |let )", lines[i])]
    if len(starts) != 1:
        raise LookupError(f"{where}: expected exactly one declaration of `{symbol}`, found {len(starts)}")
    start = starts[0]
    indent = len(pattern.match(lines[start]).group(1))  # type: ignore[union-attr]
    end = start + 1
    while end < len(lines):
        line = lines[end]
        if line.strip() == "":
            end += 1
            continue
        depth = len(line) - len(line.lstrip(" \t"))
        if depth > indent or (depth == indent and line.lstrip().startswith(_CLOSERS)):
            end += 1
            continue
        break
    span = lines[start:end]
    while span and span[-1].strip() == "":
        span.pop()
    return start + 1, "\n".join(span)


def span_hash(span: str) -> str:
    normalized = "\n".join(line.rstrip() for line in span.strip().splitlines())
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]


def pin_key(path: str, symbol: str) -> str:
    return f"{path}::{symbol}"


def pin_hash(key: str, root: Path = REPO) -> str:
    path, symbol = key.split("::")
    _, span = extract_span(read_source(path, root), symbol, key)
    return span_hash(span)


def source_text(key: str) -> str:
    path, symbol = key.split("::")
    return extract_span(read_source(path), symbol, key)[1]


def require_literal(key: str, literal: str) -> None:
    """A constant a theorem takes from the source must still be written there."""
    if literal not in source_text(key):
        raise LookupError(f"{key}: expected to find {literal!r} (the SMT model reads it)")


# ---------------------------------------------------------------------------
# Theorems
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class Variant:
    """A broken variant of a theorem that must be `sat`: what was changed, and the new query."""

    change: str
    decls: Optional[Sequence[str]] = None
    hyps: Optional[Sequence[str]] = None
    claim: Optional[str] = None


@dataclasses.dataclass(frozen=True)
class Theorem:
    name: str
    doc: str
    logic: str
    sources: Sequence[str]
    decls: Sequence[str]
    hyps: Sequence[str]
    claim: str
    sensitivity: Variant

    def _header(self, kind: str, expected: str, extra: str = "") -> List[str]:
        out = [f"; {self.name} ({kind})", ";"]
        out += [f"; {line}".rstrip() for line in self.doc.strip().splitlines()]
        out += [";", "; Modeled source (hashed in verify/smt/model_pins.json):"]
        out += [f";   {source}" for source in self.sources]
        if extra:
            out += [";", f"; {extra}"]
        out += [";", f"; Expected: {expected}", f"(set-logic {self.logic})"]
        return out

    def render(self) -> str:
        out = self._header("proof", "unsat")
        out += list(self.decls)
        out += [f"(assert {hyp})" for hyp in self.hyps]
        out += [f"(assert (not {self.claim}))", "(check-sat)", ""]
        return "\n".join(out)

    def render_vacuity(self) -> str:
        out = self._header("vacuity", "sat", "Hypotheses only: they must be satisfiable.")
        out += list(self.decls)
        out += [f"(assert {hyp})" for hyp in self.hyps]
        out += ["(check-sat)", ""]
        return "\n".join(out)

    def render_sensitivity(self) -> str:
        variant = self.sensitivity
        out = self._header("sensitivity", "sat", f"Broken on purpose: {variant.change}")
        out += list(variant.decls if variant.decls is not None else self.decls)
        out += [f"(assert {hyp})" for hyp in (variant.hyps if variant.hyps is not None else self.hyps)]
        out += [f"(assert (not {variant.claim if variant.claim is not None else self.claim}))", "(check-sat)", ""]
        return "\n".join(out)


def conj(*terms: str) -> str:
    return terms[0] if len(terms) == 1 else "(and " + " ".join(terms) + ")"


def without(items: Sequence[str], dropped: str) -> List[str]:
    if dropped not in items:
        raise ValueError(f"sensitivity variant drops a hypothesis that is not there: {dropped}")
    return [item for item in items if item != dropped]


MAX_SAFE = 9007199254740991  # Number.MAX_SAFE_INTEGER


def theorems() -> List[Theorem]:
    out: List[Theorem] = []

    # -- pkt-line header codec ---------------------------------------------------------------

    digit = (
        "(define-fun digit ((b Int)) Int (ite (and (>= b 48) (<= b 57)) (- b 48) "
        "(ite (and (>= b 97) (<= b 102)) (- b 87) (- 1))))"
    )
    lower_hex = "(or (and (>= b 48) (<= b 57)) (and (>= b 97) (<= b 102)))"
    out.append(Theorem(
        name="pkt_hex_digit_decode",
        doc=(
            "headerLength decodes one header byte as a digit: `0-9` is byte - 0x30, lowercase `a-f` is\n"
            "byte - 0x57, anything else is -1 and the header is refused. Claim: a decoded digit is in\n"
            "0..15, exactly the lowercase hex bytes decode, and uppercase `A-F` never does."
        ),
        logic="QF_LIA",
        sources=[pin_key(BOUNDED, "headerLength")],
        decls=["(declare-const b Int)", digit],
        hyps=["(>= b 0)", "(<= b 255)"],
        claim=conj(
            f"(=> (>= (digit b) 0) (and (<= (digit b) 15) {lower_hex}))",
            f"(=> (< (digit b) 0) (not {lower_hex}))",
            "(=> (and (>= b 65) (<= b 70)) (< (digit b) 0))",
        ),
        sensitivity=Variant(
            change="the `a-f` offset is 0x56 instead of 0x57, so `f` decodes as 16.",
            decls=["(declare-const b Int)", digit.replace("(- b 87)", "(- b 86)")],
        ),
    ))

    def length_of(prefix: str) -> str:
        d0, d1, d2, d3 = (f"{prefix}{i}" for i in range(4))
        return f"(+ (* 16 (+ (* 16 (+ (* 16 {d0}) {d1})) {d2})) {d3})"

    digits = [f"{p}{i}" for p in ("d", "e") for i in range(4)]
    out.append(Theorem(
        name="pkt_header_length_range_injective",
        doc=(
            "headerLength folds four digits as length = length * 16 + digit. Claim: the result is in\n"
            "0..65535, and two headers with the same length have the same four digits, so a length has\n"
            "one spelling and a reader and a writer can never disagree about where a packet ends."
        ),
        logic="QF_LIA",
        sources=[pin_key(BOUNDED, "headerLength")],
        decls=[f"(declare-const {d} Int)" for d in digits],
        hyps=[f"(and (>= {d} 0) (<= {d} 15))" for d in digits],
        claim=conj(
            f"(>= {length_of('d')} 0)",
            f"(<= {length_of('d')} 65535)",
            f"(=> (= {length_of('d')} {length_of('e')}) (and (= d0 e0) (= d1 e1) (= d2 e2) (= d3 e3)))",
        ),
        sensitivity=Variant(
            change="a digit may be 16 (the decode bound is off by one), so two spellings collide.",
            hyps=[f"(and (>= {d} 0) (<= {d} 16))" for d in digits],
        ),
    ))

    bv_decls = [
        "(declare-const n (_ BitVec 16))",
        "(define-fun hexchar ((d (_ BitVec 8))) (_ BitVec 8) (ite (bvult d #x0a) (bvadd d #x30) (bvadd d #x57)))",
        "(define-fun digit ((b (_ BitVec 8))) (_ BitVec 8) (ite (and (bvuge b #x30) (bvule b #x39)) (bvsub b #x30) "
        "(ite (and (bvuge b #x61) (bvule b #x66)) (bvsub b #x57) #xff)))",
        "(define-fun nib3 () (_ BitVec 8) (concat #x0 ((_ extract 15 12) n)))",
        "(define-fun nib2 () (_ BitVec 8) (concat #x0 ((_ extract 11 8) n)))",
        "(define-fun nib1 () (_ BitVec 8) (concat #x0 ((_ extract 7 4) n)))",
        "(define-fun nib0 () (_ BitVec 8) (concat #x0 ((_ extract 3 0) n)))",
        "(define-fun g3 () (_ BitVec 8) (digit (hexchar nib3)))",
        "(define-fun g2 () (_ BitVec 8) (digit (hexchar nib2)))",
        "(define-fun g1 () (_ BitVec 8) (digit (hexchar nib1)))",
        "(define-fun g0 () (_ BitVec 8) (digit (hexchar nib0)))",
    ]
    out.append(Theorem(
        name="pkt_header_roundtrip_bv",
        doc=(
            "packet (scopedGit) and pkt (GitRemote) write a length as `(n).toString(16).padStart(4, \"0\")`;\n"
            "headerLength reads four bytes back. Claim, over every 16-bit length: all four written bytes\n"
            "decode, and the decoded length is the written one. Bit-precise, no bound on n."
        ),
        logic="QF_BV",
        sources=[pin_key(BOUNDED, "headerLength"), pin_key(SCOPED, "packet"), pin_key(GIT_REMOTE, "pkt")],
        decls=bv_decls,
        hyps=[],
        claim=conj(
            "(not (= g3 #xff))", "(not (= g2 #xff))", "(not (= g1 #xff))", "(not (= g0 #xff))",
            "(= (concat ((_ extract 3 0) g3) ((_ extract 3 0) g2) ((_ extract 3 0) g1) ((_ extract 3 0) g0)) n)",
        ),
        sensitivity=Variant(
            change="the writer emits uppercase hex (offset 0x37), which headerLength refuses.",
            decls=[d.replace("(bvadd d #x57)", "(bvadd d #x37)") for d in bv_decls],
        ),
    ))

    # -- bounded reads -----------------------------------------------------------------------

    budget_decls = [
        "(declare-const max Int)", "(declare-const read Int)", "(declare-const c Int)",
        "(define-fun room () Int (- max read))",
        "(define-fun truncated () Bool (> c room))",
        "(define-fun kept () Int (ite truncated room c))",
        "(define-fun read2 () Int (+ read kept))",
    ]
    budget_hyps = ["(>= read 0)", "(<= read max)", "(>= c 0)", f"(<= max {MAX_SAFE})"]
    out.append(Theorem(
        name="read_packets_budget_invariant",
        doc=(
            "readPackets keeps `chunk.subarray(0, room)` with room = maxBytes - read when a chunk passes\n"
            "the cap, else the whole chunk. Claim (inductive step): the kept slice is within the chunk,\n"
            "`read` never passes maxBytes, a truncated chunk lands exactly on the cap, and an\n"
            "untruncated chunk is kept whole."
        ),
        logic="QF_LIA",
        sources=[pin_key(BOUNDED, "readPackets"), pin_key(BOUNDED, "isReadLimit")],
        decls=budget_decls,
        hyps=budget_hyps,
        claim=conj("(>= kept 0)", "(<= kept c)", "(<= read2 max)", "(=> truncated (= read2 max))",
                   "(=> (not truncated) (= kept c))"),
        sensitivity=Variant(
            change="the invariant `read <= maxBytes` is dropped, so room can be negative.",
            hyps=without(budget_hyps, "(<= read max)"),
        ),
    ))

    deliver_hyps = [
        "(>= offset 0)", "(<= offset size)",
        "(=> known (and (>= len 4) (<= len 65535)))",
        "(>= (- size offset) (ite known len 4))",
        "(and (>= h 0) (<= h 65535))",
        "(not (and (> h 0) (< h 4)))",
    ]
    out.append(Theorem(
        name="read_packets_deliver_slices_in_bounds",
        doc=(
            "One turn of the loop in readPackets' `deliver`. `known` says a header has been read and\n"
            "`len` is its packet's whole length; `h` is the header read this turn. The loop runs while\n"
            "size - offset >= (length ?? 4), and returns invalid for a header of 1 to 3.\n"
            "Claim: the header slice [offset, offset + 4) and the payload slice [offset + 4, offset + len)\n"
            "are inside the buffer and not inverted, the offset never passes the buffer, and every turn\n"
            "makes progress (the offset grows, or an unknown length becomes known), so the loop ends."
        ),
        logic="QF_LIA",
        sources=[pin_key(BOUNDED, "readPackets")],
        decls=[
            "(declare-const size Int)", "(declare-const offset Int)", "(declare-const known Bool)",
            "(declare-const len Int)", "(declare-const h Int)",
            "(define-fun offset2 () Int (ite known (+ offset len) (ite (= h 0) (+ offset 4) offset)))",
            "(define-fun known2 () Bool (and (not known) (not (= h 0))))",
        ],
        hyps=deliver_hyps,
        claim=conj(
            "(=> (not known) (<= (+ offset 4) size))",
            "(=> (and (not known) (not (= h 0))) (>= h 4))",
            "(=> known (and (<= (+ offset 4) (+ offset len)) (<= (+ offset len) size)))",
            "(<= offset2 size)",
            "(or (> offset2 offset) (and (not known) known2))",
        ),
        sensitivity=Variant(
            change="a header of 1 to 3 is no longer refused, so a payload slice can be inverted.",
            hyps=without(deliver_hyps, "(not (and (> h 0) (< h 4)))"),
        ),
    ))

    cap_decls = [
        "(declare-const max Int)", "(declare-const size Int)", "(declare-const c Int)",
        "(define-fun over () Bool (> (+ size c) max))",
        "(define-fun take () Int (- max size))",
        "(define-fun size2 () Int (ite over max (+ size c)))",
    ]
    cap_hyps = ["(>= max 0)", f"(<= max {MAX_SAFE})", "(>= size 0)", "(<= size max)", "(>= c 0)"]
    out.append(Theorem(
        name="read_at_most_cap_invariant",
        doc=(
            "readAtMost keeps `chunk.subarray(0, maxBytes - size)` and stops when size + chunk.length\n"
            "passes the cap, else the whole chunk. isReadLimit admits only non-negative safe integers.\n"
            "Claim (inductive step): size never passes maxBytes, never shrinks, stays an exactly\n"
            "representable integer, and the cut is a strict, non-negative prefix of the chunk."
        ),
        logic="QF_LIA",
        sources=[pin_key(BOUNDED, "readAtMost"), pin_key(BOUNDED, "isReadLimit")],
        decls=cap_decls,
        hyps=cap_hyps,
        claim=conj("(<= size2 max)", "(>= size2 size)", f"(<= size2 {MAX_SAFE})",
                   "(=> over (and (>= take 0) (< take c)))"),
        sensitivity=Variant(
            change="the invariant `size <= maxBytes` is dropped, so the cut can be negative.",
            hyps=without(cap_hyps, "(<= size max)"),
        ),
    ))

    copy_decls = [
        "(declare-const r Int)", "(declare-const a Int)", "(declare-const known Bool)",
        "(declare-const len Int)", "(declare-const h Int)", "(declare-const r2 Int)",
        "(declare-const known2 Bool)",
        "(define-fun first () Int (ite (= h 0) 4 h))",
        "(define-fun copied () Int (+ r a))",
        "(define-fun phi () Int (ite known r (* 2 r)))",
        "(define-fun phi2 () Int (ite known2 r2 (* 2 r2)))",
    ]
    copy_hyps = [
        "(>= r 0)", "(>= a 1)", "(>= r2 0)",
        "(=> known (and (>= len 4) (< r len)))",
        "(=> (not known) (< r 4))",
        "(>= (+ r a) (ite known len 4))",
        "(=> known (<= r2 (- (+ r a) len)))",
        "(=> (not known) (or (= h 0) (and (>= h 4) (<= h 65535))))",
        "(=> (and (not known) (>= (+ r a) first)) (<= r2 (- (+ r a) first)))",
        "(=> (and (not known) (< (+ r a) first)) (and (= r2 (+ r a)) known2))",
    ]
    require_literal(pin_key(BOUNDED, "readPackets"), "parts.length === 1 ? parts[0]! : concat(parts, size)")
    out.append(Theorem(
        name="read_packets_linear_copy_potential",
        doc=(
            "Linear growth of readPackets: `deliver` joins the held chunks (one copy of `size` bytes)\n"
            "only once a whole header (4 bytes) or a whole packet has arrived. Before a join it holds r\n"
            "bytes left from the last join plus a >= 1 bytes arrived since; after it, r2 bytes remain.\n"
            "Potential: a held byte is owed 1 more copy when its packet's length is known, 2 when not.\n"
            "Claim (amortized step): copied + phi' <= 3 * arrived + phi. Summed over a read, with\n"
            "phi = 0 at the start, total bytes copied <= 3 * total bytes read, however the network cuts\n"
            "the stream: no quadratic re-joining."
        ),
        logic="QF_LIA",
        sources=[pin_key(BOUNDED, "readPackets")],
        decls=copy_decls,
        hyps=copy_hyps,
        claim="(<= (+ copied phi2) (+ (* 3 a) phi))",
        sensitivity=Variant(
            change="the bound is 2 copies per byte instead of 3, which a header split across chunks breaks.",
            claim="(<= (+ copied phi2) (+ (* 2 a) phi))",
        ),
    ))

    # -- scoped negotiation and advertisement ------------------------------------------------

    require_literal(pin_key(GIT_PROXY, "uploadPack"), "readAtMost(decoded, 1024 * 1024)")
    cursor_hyps = [
        "(>= offset 0)", "(<= (+ offset 4) len)", "(<= len 1048576)",
        "(and (>= size 0) (<= size 65535))",
        "(not (and (> size 0) (< size 5)))",
        "(not (> (+ offset size) len))",
    ]
    out.append(Theorem(
        name="negotiation_cursor_in_bounds_and_progress",
        doc=(
            "One turn of the loop in negotiation over a body GitProxy.uploadPack capped at 1 MiB. The\n"
            "header regex matched four bytes at `offset`; `size` is its value. A size of 1 to 4, or one\n"
            "that passes the buffer, returns undefined.\n"
            "Claim: the cursor moves forward by at least 4 and never passes the buffer (so the loop ends\n"
            "within len / 4 turns and every byte is validated once), and a data packet's payload\n"
            "[offset + 4, offset + size) is non-empty and inside the buffer."
        ),
        logic="QF_LIA",
        sources=[pin_key(SCOPED, "negotiation"), pin_key(GIT_PROXY, "uploadPack")],
        decls=[
            "(declare-const len Int)", "(declare-const offset Int)", "(declare-const size Int)",
            "(define-fun offset2 () Int (ite (= size 0) (+ offset 4) (+ (+ offset 4) (- size 4))))",
        ],
        hyps=cursor_hyps,
        claim=conj(
            "(>= (- offset2 offset) 4)", "(<= offset2 len)",
            "(=> (> size 0) (and (>= (- size 4) 1) (<= (+ offset size) len) (= offset2 (+ offset size))))",
        ),
        sensitivity=Variant(
            change="a size of 1 to 4 is no longer refused, so the cursor can stall or step backwards.",
            hyps=without(cursor_hyps, "(not (and (> size 0) (< size 5)))"),
        ),
    ))

    head_suffix = " HEAD\\0side-band-64k ofs-delta symref=HEAD:refs/heads/"
    ref_infix = " refs/heads/"
    service = "# service=git-upload-pack\\n"
    for literal in (head_suffix, ref_infix, service):
        require_literal(pin_key(GIT_PROXY, "uploadPack"), literal)
    require_literal(pin_key(SCOPED, "validBranch"), "branch.length <= 255")
    head_const = len(" HEAD") + 1 + len("side-band-64k ofs-delta symref=HEAD:refs/heads/") + 1  # NUL, then LF
    ref_const = len(ref_infix) + 1
    service_len = len("# service=git-upload-pack") + 1
    adv_hyps = [
        "(>= units 1)", "(<= units 255)", "(>= bytes units)", "(<= bytes (* 3 units))",
        "(or (= tip 40) (= tip 64))",
    ]
    out.append(Theorem(
        name="scoped_advertisement_fits_pkt_line",
        doc=(
            "scopedGit.packet writes a length with no cap of its own: over 65,535 it would take a fifth\n"
            "hex digit and corrupt the framing. GitProxy.uploadPack frames two lines that hold the\n"
            "branch: `<tip> HEAD\\0side-band-64k ofs-delta symref=HEAD:refs/heads/<branch>\\n` and\n"
            "`<tip> refs/heads/<branch>\\n`. validBranch admits at most 255 UTF-16 units, and well-formed\n"
            "UTF-16 encodes to at most 3 UTF-8 bytes per unit; a tip is 40 or 64 hex digits.\n"
            "Claim: both framed lines fit four hex digits with room to spare, and the whole synthetic\n"
            "advertisement is under 2 KiB."
        ),
        logic="QF_LIA",
        sources=[pin_key(GIT_PROXY, "uploadPack"), pin_key(SCOPED, "validBranch"), pin_key(SCOPED, "packet")],
        decls=[
            "(declare-const units Int)", "(declare-const bytes Int)", "(declare-const tip Int)",
            f"(define-fun headline () Int (+ 4 tip {head_const} bytes))",
            f"(define-fun refline () Int (+ 4 tip {ref_const} bytes))",
            f"(define-fun advertisement () Int (+ 4 {service_len} 4 headline refline 4))",
        ],
        hyps=adv_hyps,
        claim=conj("(<= headline 65535)", "(<= refline 65535)", "(<= advertisement 2048)"),
        sensitivity=Variant(
            change="validBranch's 255-unit cap is dropped, so a long branch overflows the header.",
            hyps=without(adv_hyps, "(<= units 255)"),
        ),
    ))

    require_literal(pin_key(GIT_REMOTE, "maxPktBytes"), "65_520")
    out.append(Theorem(
        name="ls_refs_pkt_cap_fits_four_hex_digits",
        doc=(
            "GitRemote.pkt refuses a line over maxPktBytes - 4 = 65,516, first by UTF-16 units (before\n"
            "encoding it) and then by UTF-8 bytes. A string's UTF-8 form has at least as many bytes as\n"
            "it has UTF-16 units.\n"
            "Claim: an accepted line frames to at most 65,520 bytes, which four hex digits can say, and\n"
            "the early refusal by units never refuses a line the byte check would accept."
        ),
        logic="QF_LIA",
        sources=[pin_key(GIT_REMOTE, "pkt"), pin_key(GIT_REMOTE, "maxPktBytes")],
        decls=[
            "(declare-const units Int)", "(declare-const bytes Int)",
            "(define-fun early () Bool (> units (- 65520 4)))",
            "(define-fun late () Bool (> bytes (- 65520 4)))",
            "(define-fun accepted () Bool (and (not early) (not late)))",
            "(define-fun framed () Int (+ bytes 4))",
        ],
        hyps=["(>= units 0)", "(>= bytes units)", "(<= bytes (* 3 units))"],
        claim=conj("(=> accepted (and (>= framed 4) (<= framed 65520) (<= framed 65535)))", "(=> early late)"),
        sensitivity=Variant(
            change="only the UTF-16 unit check runs, so a multi-byte line passes the cap.",
            decls=[
                "(declare-const units Int)", "(declare-const bytes Int)",
                "(define-fun early () Bool (> units (- 65520 4)))",
                "(define-fun late () Bool false)",
                "(define-fun accepted () Bool (and (not early) (not late)))",
                "(define-fun framed () Int (+ bytes 4))",
            ],
            claim="(=> accepted (and (>= framed 4) (<= framed 65520) (<= framed 65535)))",
        ),
    ))

    # -- Effect client invariants ------------------------------------------------------------

    require_literal(pin_key(REDIRECTS, "isRedirect"), "status === 0 || (status >= 300 && status < 400)")
    gate_decls = [
        "(declare-const s Int)",
        "(define-fun redirect () Bool (or (= s 0) (and (>= s 300) (< s 400))))",
        "(define-fun failure () Bool (and (not redirect) (>= s 300)))",
        "(define-fun success () Bool (and (not redirect) (not failure)))",
    ]
    out.append(Theorem(
        name="credentialed_status_gate_partition",
        doc=(
            "CodeStorage's `send` and GitProxy.uploadPack run every credentialed request with redirect\n"
            "following off, refuse an answer isRedirect names (any 3xx, or the status 0 a browser gives\n"
            "an opaque redirect), and `send` fails on any other status over 299.\n"
            "Claim: redirect, failure and success partition the statuses; a body is decoded as a success\n"
            "only for 1..299; and no status the proxy passes to the guest is a redirect."
        ),
        logic="QF_LIA",
        sources=[pin_key(REDIRECTS, "isRedirect"), pin_key(CODE_STORAGE, "send"), pin_key(GIT_PROXY, "uploadPack")],
        decls=gate_decls,
        hyps=["(>= s 0)", "(<= s 999)"],
        claim=conj(
            "(or redirect failure success)",
            "(not (and redirect failure))", "(not (and redirect success))", "(not (and failure success))",
            "(=> success (and (>= s 1) (<= s 299)))",
            "(=> (not redirect) (and (not (= s 0)) (or (< s 300) (>= s 400))))",
        ),
        sensitivity=Variant(
            change="isRedirect forgets the opaque status 0, so a redirect counts as a success.",
            decls=[gate_decls[0], "(define-fun redirect () Bool (and (>= s 300) (< s 400)))"] + gate_decls[2:],
        ),
    ))

    remote_decls = [
        "(declare-const s Int)",
        "(define-fun notfound () Bool (or (= s 401) (= s 403) (= s 404)))",
        "(define-fun unavailable () Bool (and (not notfound) (or (= s 0) (and (>= s 300) (< s 400)) (>= s 300))))",
        "(define-fun reads () Bool (and (not notfound) (not unavailable)))",
    ]
    for symbol in ("head", "ref"):
        require_literal(pin_key(GIT_REMOTE, symbol), "if (isRedirect(status) || status >= 300)")
    out.append(Theorem(
        name="git_remote_status_gate",
        doc=(
            "GitRemote.head and GitRemote.ref answer 401/403/404 with `not_found`, a redirect the\n"
            "transport did not follow (isRedirect: any 3xx or the opaque status 0) or any other status\n"
            "over 299 with `unavailable`, and only then look at the content type and read pkt-lines.\n"
            "Claim: the pkt-line reader runs only for statuses 1..299. The sensitivity variant is the\n"
            "gate as it was before this suite (`status >= 300` alone): an opaque redirect to a\n"
            "credentialed request reached the reader and was reported as `invalid_response`."
        ),
        logic="QF_LIA",
        sources=[pin_key(GIT_REMOTE, "head"), pin_key(GIT_REMOTE, "ref"), pin_key(REDIRECTS, "isRedirect")],
        decls=remote_decls,
        hyps=["(>= s 0)", "(<= s 999)"],
        claim="(=> reads (and (>= s 1) (<= s 299)))",
        sensitivity=Variant(
            change="the gate is `status >= 300` alone, the code before the fix: status 0 is read.",
            decls=remote_decls[:2] + [
                "(define-fun unavailable () Bool (and (not notfound) (>= s 300)))", remote_decls[3]
            ],
        ),
    ))

    require_literal(pin_key(CODE_STORAGE, "tokenTtlSeconds"), "= 300")
    require_literal(pin_key(CODE_STORAGE, "send"), "issuedAt: Math.floor(now / 1000)")
    require_literal(pin_key(CODE_STORAGE, "send"), "ttlSeconds: tokenTtlSeconds")
    require_literal(pin_key(CODE_STORAGE, "gitRemote"), "issuedAt: Math.floor(now / 1000)")
    require_literal(pin_key(CODE_STORAGE, "gitRemote"), "ttlSeconds: tokenTtlSeconds")
    require_literal(pin_key(TOKEN, "sign"), "exp: claims.issuedAt + claims.ttlSeconds")
    out.append(Theorem(
        name="token_expiry_window",
        doc=(
            "Every token `send` and `gitRemote` sign has iat = floor(now / 1000) and\n"
            "exp = iat + tokenTtlSeconds (300), written by token.sign.\n"
            "Claim: a token lives exactly 300 seconds, under the 3,600 Code Storage allows; it is never\n"
            "issued in the future; and it expires within the last second of the five minutes after the\n"
            "request's clock reading, never later."
        ),
        logic="QF_NIA",
        sources=[
            pin_key(CODE_STORAGE, "tokenTtlSeconds"), pin_key(CODE_STORAGE, "send"),
            pin_key(CODE_STORAGE, "gitRemote"), pin_key(TOKEN, "sign"),
        ],
        decls=[
            "(declare-const now Int)",
            "(define-fun iat () Int (div now 1000))",
            "(define-fun exp () Int (+ iat 300))",
        ],
        hyps=["(>= now 0)"],
        claim=conj(
            "(= (- exp iat) 300)", "(<= (- exp iat) 3600)", "(<= (* iat 1000) now)",
            "(<= (* exp 1000) (+ now 300000))", "(> (* exp 1000) (+ now 299000))",
        ),
        sensitivity=Variant(
            change="iat is rounded up instead of down, so a token is issued in the future.",
            decls=[
                "(declare-const now Int)",
                "(define-fun iat () Int (div (+ now 999) 1000))",
                "(define-fun exp () Int (+ iat 300))",
            ],
        ),
    ))

    file_decls = [
        "(declare-const max Int)", "(declare-const declared Int)", "(declare-const hasDeclared Bool)",
        "(declare-const actual Int)",
        "(declare-const identity Bool)",
        "(define-fun refusedEarly () Bool (and identity hasDeclared (> declared max)))",
        "(define-fun kept () Int (ite (> actual max) max actual))",
        "(define-fun truncated () Bool (> actual max))",
        "(define-fun success () Bool (and (not refusedEarly) (not truncated)))",
    ]
    require_literal(pin_key(CODE_STORAGE, "readFile"), 'encoding === undefined || encoding === "identity"')
    require_literal(pin_key(CODE_STORAGE, "readFile"), "if (declared > options.maxBytes)")
    require_literal(pin_key(CODE_STORAGE, "readFile"), "if (truncated)")
    out.append(Theorem(
        name="read_file_two_level_cap",
        doc=(
            "readFile checks Content-Length early only on identity responses, then reads\n"
            "the body through readAtMost and refuses it when truncated. readAtMost keeps\n"
            "min(actual, maxBytes) bytes and reports truncation exactly when actual > maxBytes\n"
            "(proved in formal/CodeStorageFormal/Bounded.lean). `declared` is whatever the server\n"
            "claimed, or absent; nothing ties it to `actual`.\n"
            "Claim: a successful read returns the whole body and it fits maxBytes, even when\n"
            "Content-Length is missing or lies. Coded responses succeed exactly when the decoded body fits."
        ),
        logic="QF_LIA",
        sources=[pin_key(CODE_STORAGE, "readFile"), pin_key(BOUNDED, "readAtMost"), pin_key(BOUNDED, "isReadLimit")],
        decls=file_decls,
        hyps=["(>= max 0)", f"(<= max {MAX_SAFE})", "(>= actual 0)"],
        claim="(and (=> success (and (= kept actual) (<= kept max))) "
              "(=> (not identity) (= success (<= actual max))))",
        sensitivity=Variant(
            change="the truncation check is dropped, so a lying Content-Length returns a cut file.",
            decls=file_decls[:-1] + ["(define-fun success () Bool (not refusedEarly))"],
        ),
    ))

    require_literal(pin_key(CODE_STORAGE, "retryAfterMillis"), "Math.max(0, at - now)")
    require_literal(pin_key(CODE_STORAGE, "retryAfterMillis"), "Number.isSafeInteger(millis)")
    retry_decls = [
        "(declare-const isDelta Bool)", "(declare-const seconds Int)", "(declare-const at Int)",
        "(declare-const now Int)",
        "(define-fun result () Int (ite isDelta (* seconds 1000) (ite (> (- at now) 0) (- at now) 0)))",
    ]
    out.append(Theorem(
        name="retry_after_millis_non_negative",
        doc=(
            "retryAfterMillis turns `Retry-After` into milliseconds from now: digits (so a non-negative\n"
            "count of seconds) times 1000 if safe, or a parsed HTTP date minus the clock, floored at 0.\n"
            "Claim: given a valid input, the returned delay is safe and nonnegative. The policy never gets a\n"
            "negative time, even for a date in the past."
        ),
        logic="QF_LIA",
        sources=[pin_key(CODE_STORAGE, "retryAfterMillis")],
        decls=retry_decls,
        hyps=["(>= seconds 0)", f"(=> isDelta (<= (* seconds 1000) {MAX_SAFE}))",
              "(>= now 0)", "(<= at 8640000000000000)"],
        claim=f"(and (>= result 0) (<= result {MAX_SAFE}))",
        sensitivity=Variant(
            change="the `Math.max(0, ...)` floor is dropped, so a date in the past is a negative delay.",
            decls=retry_decls[:4] + ["(define-fun result () Int (ite isDelta (* seconds 1000) (- at now)))"],
        ),
    ))

    # -- string-theory proofs ----------------------------------------------------------------

    # -- character-level proofs ---------------------------------------------------------------
    # A claim about every character of a matched string is stated for one arbitrary character `c`
    # (and, where position matters, one arbitrary index `i`): the solver must rule out every choice.

    require_literal(pin_key(CODE_STORAGE, "problemCode"), "/^[a-z][a-z0-9_]{0,63}$/")
    code_decls = [
        "(declare-const first Int)", "(declare-const tail Int)", "(declare-const c Int)",
        "(define-fun lower ((x Int)) Bool (and (>= x 97) (<= x 122)))",
        "(define-fun tailclass ((x Int)) Bool (or (lower x) (and (>= x 48) (<= x 57)) (= x 95)))",
        "(define-fun len () Int (+ 1 tail))",
    ]
    out.append(Theorem(
        name="problem_code_regex_bounded",
        doc=(
            "problemCode lets a provider's `code` into an error only when it matches\n"
            "/^[a-z][a-z0-9_]{0,63}$/: one lowercase letter, then `tail` characters (0 to 63) from\n"
            "[a-z0-9_]. `c` is any character of an accepted code.\n"
            "Claim: an accepted code has 1 to 64 characters, and none is a space, newline, quote, slash,\n"
            "backslash, NUL or any other character outside `0`..`z`: it is an identifier, never free\n"
            "text."
        ),
        logic="QF_LIA",
        sources=[pin_key(CODE_STORAGE, "problemCode")],
        decls=code_decls,
        hyps=["(lower first)", "(>= tail 0)", "(<= tail 63)", "(or (= c first) (and (>= tail 1) (tailclass c)))"],
        claim=conj(
            "(>= len 1)", "(<= len 64)", "(>= c 48)", "(<= c 122)",
            "(not (= c 32))", "(not (= c 10))", "(not (= c 34))", "(not (= c 47))", "(not (= c 92))", "(not (= c 0))",
        ),
        sensitivity=Variant(
            change="the tail class admits a space, so free text passes.",
            decls=code_decls[:4] + [
                "(define-fun tailclass ((x Int)) Bool (or (lower x) (and (>= x 48) (<= x 57)) (= x 95) (= x 32)))",
                code_decls[5],
            ],
        ),
    ))

    require_literal(pin_key(SCOPED, "validBranch"), "/[\\x00-\\x20\\x7f~^:?*[\\\\]/")
    require_literal(pin_key(GIT_REMOTE, "listedRef"), "/^([0-9a-f]{40}|[0-9a-f]{64}) ")
    infix_codes = sorted(set(ord(ch) for ch in "refs/heads/"))
    line_decls = [
        "(declare-const tip Int)", "(declare-const n Int)", "(declare-const i Int)", "(declare-const c Int)",
        f"(define-fun infix () Int {len(' refs/heads/')})",
        "(define-fun len () Int (+ tip infix n 1))",
        "(define-fun hexdigit ((x Int)) Bool (or (and (>= x 48) (<= x 57)) (and (>= x 97) (<= x 102))))",
        "(define-fun infixchar ((x Int)) Bool (or " + " ".join(f"(= x {code})" for code in infix_codes) + "))",
        "(define-fun forbidden ((x Int)) Bool (or (and (>= x 0) (<= x 32)) (= x 127) (= x 126) (= x 94) (= x 58) "
        "(= x 63) (= x 42) (= x 91) (= x 92)))",
    ]
    line_hyps = [
        "(or (= tip 40) (= tip 64))", "(>= n 1)", "(<= n 255)", "(>= i 0)", "(< i len)", "(>= c 0)", "(<= c 65535)",
        "(=> (< i tip) (hexdigit c))",
        "(=> (= i tip) (= c 32))",
        "(=> (and (> i tip) (< i (+ tip infix))) (infixchar c))",
        "(=> (and (>= i (+ tip infix)) (< i (+ tip infix n))) (not (forbidden c)))",
        "(=> (= i (- len 1)) (= c 10))",
    ]
    out.append(Theorem(
        name="scoped_ref_line_no_injection",
        doc=(
            "GitProxy.uploadPack writes `<tip> refs/heads/<branch>\\n` into the advertisement it\n"
            "synthesizes. validBranch refuses a branch holding any UTF-16 unit in\n"
            "/[\\x00-\\x20\\x7f~^:?*[\\\\]/; the tip is the 40 or 64 hex digits listedRef took from the\n"
            "upstream's ls-refs answer. `c` is the unit at an arbitrary index `i` of the line.\n"
            "Claim: the line holds no NUL, its only space is the one after the tip, and its only\n"
            "newline is its last unit, so a branch name can never start a second ref line or a\n"
            "capability list."
        ),
        logic="QF_LIA",
        sources=[pin_key(SCOPED, "validBranch"), pin_key(GIT_PROXY, "uploadPack"), pin_key(GIT_REMOTE, "listedRef")],
        decls=line_decls,
        hyps=line_hyps,
        claim=conj("(not (= c 0))", "(=> (= c 32) (= i tip))", "(=> (= c 10) (= i (- len 1)))"),
        sensitivity=Variant(
            change="the forbidden class is \\x00-\\x09 and \\x0b-\\x20: it forgets the newline.",
            decls=line_decls[:8] + [
                "(define-fun forbidden ((x Int)) Bool (or (and (>= x 0) (<= x 9)) (and (>= x 11) (<= x 32)) (= x 127)))"
            ],
        ),
    ))

    require_literal(pin_key(CODE_STORAGE, "gitRemote"), 'namespace === "ephemeral" ? "+ephemeral" : ""')
    require_literal(pin_key(CODE_STORAGE, "gitRemote"), 'repo.split("/").map(encodeURIComponent).join("/")')
    uri_out = (
        '(re.union (re.range "0" "9") (re.range "A" "Z") (re.range "a" "z") (str.to_re "-") (str.to_re "_") '
        '(str.to_re ".") (str.to_re "!") (str.to_re "~") (str.to_re "*") (str.to_re "\'") (str.to_re "(") '
        '(str.to_re ")") (str.to_re "%") (str.to_re "/"))'
    )
    out.append(Theorem(
        name="namespace_plus_separator",
        doc=(
            "gitRemote builds a remote path from encodeURIComponent of each `/`-separated segment, then\n"
            "appends `+ephemeral` for the ephemeral namespace, then `.git`. encodeURIComponent emits\n"
            "only ASCII letters, digits, `-_.!~*'()` and `%` escapes (ECMA-262 Encode); it writes a\n"
            "literal `+` as `%2B`.\n"
            "Claim: for every pair of encoded paths p and q, `p.git` differs from `q+ephemeral.git`:\n"
            "no repository's default remote is another repository's ephemeral remote."
        ),
        logic="QF_S",
        sources=[pin_key(CODE_STORAGE, "gitRemote"), pin_key(CODE_STORAGE, "validRepo")],
        decls=["(declare-const p String)", "(declare-const q String)"],
        hyps=[f"(str.in_re p (re.* {uri_out}))", f"(str.in_re q (re.* {uri_out}))"],
        claim='(not (= (str.++ p ".git") (str.++ q "+ephemeral.git")))',
        sensitivity=Variant(
            change="segments are joined unencoded, so a repository named `x+ephemeral` collides.",
            hyps=["(str.in_re p (re.* re.allchar))", "(str.in_re q (re.* re.allchar))"],
        ),
    ))

    return out


# Declarations the Lean library models (formal/CodeStorageFormal/*.lean). They are pinned too, so a
# change to one fails this suite until the Lean model is reviewed against it.
LEAN_MODELED: Dict[str, str] = {
    pin_key(SCOPED, "validBranch"): "formal/CodeStorageFormal/Branch.lean",
    pin_key(SCOPED, "negotiation"): "formal/CodeStorageFormal/Negotiation.lean",
    pin_key(SCOPED, "packet"): "formal/CodeStorageFormal/PktLine.lean",
    pin_key(CODE_STORAGE, "nextCursor"): "formal/CodeStorageFormal/Client.lean",
    pin_key(CODE_STORAGE, "readFile"): "formal/CodeStorageFormal/Bounded.lean",
    pin_key(CODE_STORAGE, "validRepo"): "formal/CodeStorageFormal/Repo.lean",
    pin_key(CODE_STORAGE, "gitRemote"): "formal/CodeStorageFormal/Client.lean",
    pin_key(CODE_STORAGE, "problemCode"): "formal/CodeStorageFormal/Client.lean",
    pin_key(CODE_STORAGE, "send"): "formal/CodeStorageFormal/Client.lean",
    pin_key(CODE_STORAGE, "tokenTtlSeconds"): "formal/CodeStorageFormal/Client.lean",
    pin_key(BOUNDED, "headerLength"): "formal/CodeStorageFormal/PktLine.lean",
    pin_key(BOUNDED, "readPackets"): "formal/CodeStorageFormal/PktLine.lean",
    pin_key(BOUNDED, "readAtMost"): "formal/CodeStorageFormal/Bounded.lean",
    pin_key(REDIRECTS, "isRedirect"): "formal/CodeStorageFormal/Client.lean",
    pin_key(GIT_REMOTE, "head"): "formal/CodeStorageFormal/Client.lean",
    pin_key(GIT_REMOTE, "ref"): "formal/CodeStorageFormal/Client.lean",
    pin_key(GIT_REMOTE, "pkt"): "formal/CodeStorageFormal/PktLine.lean",
    pin_key(TOKEN, "sign"): "formal/CodeStorageFormal/Client.lean",
}


def all_pin_keys(items: Sequence[Theorem]) -> List[str]:
    keys = set(LEAN_MODELED)
    for item in items:
        keys.update(item.sources)
    return sorted(keys)


# ---------------------------------------------------------------------------
# Drift guards
# ---------------------------------------------------------------------------


def check_pins(keys: Sequence[str], pins_file: Path = PINS_FILE, root: Path = REPO) -> List[str]:
    """Every failure of the pin file against the source, as messages. Empty means no drift."""
    if not pins_file.is_file():
        return [f"{pins_file.name} is missing (run --update-pins after reviewing every model)"]
    try:
        pinned = json.loads(pins_file.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        return [f"{pins_file.name} is not JSON: {error}"]
    if not isinstance(pinned, dict):
        return [f"{pins_file.name} is not a JSON object"]
    failures: List[str] = []
    for key in keys:
        try:
            actual = pin_hash(key, root)
        except (LookupError, OSError) as error:
            failures.append(f"{key}: cannot hash the source ({error})")
            continue
        expected = pinned.get(key)
        if expected is None:
            failures.append(f"{key}: no pin (a model reads this declaration; run --update-pins after review)")
        elif expected != actual:
            failures.append(f"{key}: source changed (pinned {expected}, now {actual}); re-review the model")
    for key in sorted(set(pinned) - set(keys)):
        failures.append(f"{key}: pinned but no model reads it (stale pin)")
    return failures


def write_pins(keys: Sequence[str]) -> None:
    PINS_FILE.write_text(json.dumps({key: pin_hash(key) for key in keys}, indent=2) + "\n", encoding="utf-8")


def rendered(items: Sequence[Theorem]) -> Dict[Path, str]:
    files: Dict[Path, str] = {}
    for item in items:
        files[PROOFS / f"{item.name}.smt2"] = item.render()
        files[PROOFS / "vacuity" / f"{item.name}.smt2"] = item.render_vacuity()
        files[PROOFS / "sensitivity" / f"{item.name}.smt2"] = item.render_sensitivity()
    return files


def check_rendered(files: Dict[Path, str]) -> List[str]:
    failures: List[str] = []
    for path, text in sorted(files.items()):
        rel = path.relative_to(REPO)
        if not path.is_file():
            failures.append(f"{rel}: missing (run --emit)")
        elif path.read_text(encoding="utf-8") != text:
            failures.append(f"{rel}: differs from what the suite renders (run --emit and review the diff)")
    if PROOFS.is_dir():
        for path in sorted(PROOFS.rglob("*.smt2")):
            if path not in files:
                failures.append(f"{path.relative_to(REPO)}: no theorem renders this file (stale proof)")
    return failures


def emit(files: Dict[Path, str]) -> None:
    if PROOFS.is_dir():
        for path in PROOFS.rglob("*.smt2"):
            if path not in files:
                path.unlink()
    for path, text in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


# ---------------------------------------------------------------------------
# Solving
# ---------------------------------------------------------------------------


def solve(path: Path, timeout: int) -> Tuple[str, float]:
    started = time.monotonic()
    try:
        done = subprocess.run(
            ["z3", f"-T:{timeout}", str(path)], capture_output=True, text=True, timeout=timeout + 10, check=False
        )
        lines = done.stdout.strip().splitlines()
        answer = lines[0].strip() if lines else f"no answer (exit {done.returncode}) {done.stderr.strip()}"
    except subprocess.TimeoutExpired:
        answer = "timeout"
    return answer, time.monotonic() - started


def run_solver(items: Sequence[Theorem], only: str, timeout: int) -> Tuple[int, int]:
    """Solve every file. Returns (queries passed, queries failed)."""
    passed = failed = 0
    for item in items:
        if only and not re.search(only, item.name):
            continue
        row = []
        for kind, sub, expected in (("proof", "", "unsat"), ("vacuity", "vacuity", "sat"), ("sensitivity", "sensitivity", "sat")):
            answer, seconds = solve(PROOFS / sub / f"{item.name}.smt2", timeout)
            ok = answer == expected
            passed += ok
            failed += not ok
            row.append(f"{kind} {answer}{'' if ok else f' (expected {expected})'} {seconds * 1000:.0f}ms")
        status = "ok  " if all("expected" not in cell for cell in row) else "FAIL"
        print(f"  {status} {item.name}: " + "; ".join(row))
    return passed, failed


# ---------------------------------------------------------------------------
# Self-test: the drift guard must fail closed
# ---------------------------------------------------------------------------


def self_test(keys: Sequence[str]) -> List[str]:
    """Mutate copies of the pin file and of a source file; every mutation must be reported."""
    import tempfile

    problems: List[str] = []
    baseline = check_pins(keys)
    if baseline:
        return ["self-test needs a clean baseline first: " + baseline[0]]
    pinned = json.loads(PINS_FILE.read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch)
        pins = root / "model_pins.json"

        def expect(label: str, needle: str, source_root: Path = REPO) -> None:
            failures = check_pins(keys, pins, source_root)
            if not any(needle in failure for failure in failures):
                problems.append(f"{label}: not reported (got {failures or 'no failures'})")

        victim = keys[0]
        pins.write_text(json.dumps({**pinned, victim: "0" * 16}), encoding="utf-8")
        expect("a wrong pin hash", "source changed")
        pins.write_text(json.dumps({k: v for k, v in pinned.items() if k != victim}), encoding="utf-8")
        expect("a deleted pin", "no pin")
        pins.write_text(json.dumps({**pinned, "src/Gone.ts::gone": "0" * 16}), encoding="utf-8")
        expect("a stale pin", "stale pin")
        pins.write_text("{ not json", encoding="utf-8")
        expect("an unreadable pin file", "not JSON")
        pins.unlink()
        expect("a missing pin file", "is missing")

        # One changed character inside a modeled declaration, in a scratch copy of src/.
        shutil.copytree(REPO / "src", root / "src")
        pins.write_text(json.dumps(pinned), encoding="utf-8")
        for key in keys:
            path, symbol = key.split("::")
            original = (REPO / path).read_text(encoding="utf-8")
            line, span = extract_span(original, symbol, key)
            mutated_span = span + " // drift"
            lines = original.split("\n")
            end = line - 1 + len(span.split("\n"))
            lines[end - 1] = lines[end - 1] + " // drift"
            (root / path).write_text("\n".join(lines), encoding="utf-8")
            if span_hash(mutated_span) == span_hash(span):
                problems.append(f"{key}: hash blind to an appended token")
            failures = check_pins(keys, pins, root)
            if not any(failure.startswith(f"{key}: source changed") for failure in failures):
                problems.append(f"{key}: a source edit inside the declaration was not reported")
            (root / path).write_text(original, encoding="utf-8")
        if check_pins(keys, pins, root):
            problems.append("restoring the scratch sources did not restore a clean check")
    return problems


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", default="", help="regex; solve only matching theorems")
    ap.add_argument("--timeout", type=int, default=60, help="per-query solver timeout in seconds")
    ap.add_argument("--check-pins", action="store_true", help="check pins and rendered files; no solver")
    ap.add_argument("--update-pins", action="store_true", help="re-pin modeled sources after review")
    ap.add_argument("--emit", action="store_true", help="rewrite the .smt2 files")
    ap.add_argument("--self-test", action="store_true", help="prove the drift guard fails closed")
    ap.add_argument("--list", action="store_true", help="list theorems and exit")
    ap.add_argument("--stats", action="store_true", help="print counts as JSON and exit")
    args = ap.parse_args()

    try:
        items = theorems()
    except LookupError as error:
        print(f"FAIL: model is stale: {error}", file=sys.stderr)
        return 1
    names = [item.name for item in items]
    if len(set(names)) != len(names):
        print("FAIL: duplicate theorem names", file=sys.stderr)
        return 1
    keys = all_pin_keys(items)
    files = rendered(items)

    if args.list:
        for item in items:
            print(f"{item.name}  [{item.logic}]  {', '.join(item.sources)}")
        return 0
    if args.stats:
        print(json.dumps({
            "theorems": len(items), "smt2_files": len(files), "source_pins": len(keys),
            "lean_modeled_pins": len(LEAN_MODELED),
        }))
        return 0
    if args.update_pins:
        write_pins(keys)
        print(f"pinned {len(keys)} declarations in {PINS_FILE.relative_to(REPO)}")
    if args.emit:
        emit(files)
        print(f"wrote {len(files)} files under {PROOFS.relative_to(REPO)}")
    if args.update_pins or args.emit:
        return 0

    if args.self_test:
        problems = self_test(keys)
        for problem in problems:
            print(f"FAIL: {problem}", file=sys.stderr)
        if not problems:
            print(f"self-test: drift guard fails closed on 5 pin-file mutations and {len(keys)} source mutations")
        return 1 if problems else 0

    failures = check_pins(keys) + check_rendered(files)
    for failure in failures:
        print(f"FAIL: {failure}", file=sys.stderr)
    if failures:
        print(f"SMT suite: {len(failures)} drift failure(s); nothing solved", file=sys.stderr)
        return 1
    print(f"pins: {len(keys)} modeled declarations match {PINS_FILE.relative_to(REPO)}")
    print(f"files: {len(files)} rendered .smt2 files match the tree")
    if args.check_pins:
        return 0

    if shutil.which("z3") is None:
        print("FAIL: z3 is not on PATH", file=sys.stderr)
        return 1
    passed, failed = run_solver(items, args.only, args.timeout)
    solved = [item for item in items if not args.only or re.search(args.only, item.name)]
    print(
        f"SMT suite: {len(solved)} theorems, {passed} queries as expected "
        f"({len(solved)} unsat proofs, {len(solved)} sat vacuity, {len(solved)} sat sensitivity), {failed} failed"
    )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
