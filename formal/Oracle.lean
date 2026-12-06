/-
  Differential oracle: answers one query per input line from the machine-checked models, so
  `tools/lean-differential.ts` can compare the TypeScript implementation against them.

    lake exe oracle <vectors-file>

  Queries (hex is lowercase; `-` is the empty list):
    B <utf16 units, 4 hex each>             validBranch          -> 0 | 1
    R <utf16 units, 4 hex each>             validRepo            -> 0 | 1
    P <bytes, 2 hex each>                   parsePackets         -> <invalid 0|1> <pkt,pkt,...>
    N <tip bytes> <body bytes>              negotiation          -> none | <bytes>
    A <cap, 8 hex> <chunk bytes>...         readAtMost           -> <truncated 0|1> <bytes>
    S <status, 4 hex>                       sendOutcome/remoteGate -> <redirect|failure|success> <notFound|unavailable|read>
    C <bytes>                               problemCodeOk        -> 0 | 1

  The byte-level lexer for `N` is unproved glue around the proved `negotiation` state machine;
  the differential run is what checks it.
-/
import CodeStorageFormal.Branch
import CodeStorageFormal.Repo
import CodeStorageFormal.Negotiation
import CodeStorageFormal.PktLine
import CodeStorageFormal.Bounded
import CodeStorageFormal.Client

open CodeStorageFormal

namespace Oracle

def mkStr (cs : List Char) : String := cs.foldl String.push ""

def ascii (s : String) : List Nat := s.toList.map Char.toNat

def parseHexAux (width : Nat) : List Char → Nat → Nat → List Nat → Option (List Nat)
  | [], _, k, acc => if k = 0 then some acc.reverse else none
  | c :: cs, v, k, acc =>
    match hexDigit c.toNat with
    | none => none
    | some d =>
      if k + 1 = width then parseHexAux width cs 0 0 ((v * 16 + d) :: acc)
      else parseHexAux width cs (v * 16 + d) (k + 1) acc

def parseHex (width : Nat) (cs : List Char) : Option (List Nat) :=
  if cs = ['-'] then some [] else parseHexAux width cs 0 0 []

def toHex (bytes : List Nat) : String :=
  if bytes.isEmpty then "-"
  else mkStr (bytes.flatMap fun b => [Char.ofNat (hexChar (b / 16 % 16)), Char.ofNat (hexChar (b % 16))])

def splitSpaces : List Char → List (List Char)
  | [] => [[]]
  | c :: cs =>
    match splitSpaces cs with
    | [] => [[c]]
    | w :: ws => if c = ' ' then [] :: w :: ws else (c :: w) :: ws

def bit (b : Bool) : String := if b then "1" else "0"

def isHexByte (b : Nat) : Bool := (hexDigit b).isSome

def stripPrefix? (p l : List Nat) : Option (List Nat) :=
  if p.isPrefixOf l then some (l.drop p.length) else none

/-- `((?: (?:side-band-64k|ofs-delta))*)\n$` -/
def lexCaps : Nat → List Nat → Option (List Cap)
  | 0, _ => none
  | fuel + 1, rest =>
    if rest = [0x0A] then some []
    else
      match stripPrefix? (ascii " side-band-64k") rest with
      | some r => (lexCaps fuel r).map (Cap.sideBand64k :: ·)
      | none =>
        match stripPrefix? (ascii " ofs-delta") rest with
        | some r => (lexCaps fuel r).map (Cap.ofsDelta :: ·)
        | none => none

/-- One payload as the packet the state machine sees. The patterns are ASCII, and a fatal UTF-8
    decode is injective, so matching bytes is matching the decoded line. -/
def lexLine (line : List Nat) : PktLine :=
  if line = ascii "done\n" then .done
  else
    match stripPrefix? (ascii "want ") line with
    | some r =>
      let sha := r.takeWhile isHexByte
      let tail := r.drop sha.length
      if sha.length = 40 ∨ sha.length = 64 then
        match lexCaps (tail.length + 1) tail with
        | some caps => .want (mkStr (sha.map Char.ofNat)) caps
        | none => .other
      else .other
    | none =>
      match stripPrefix? (ascii "have ") line with
      | some r =>
        if (r.length = 41 ∨ r.length = 65) ∧ r.getLast? = some 0x0A ∧ r.dropLast.all isHexByte then
          .have_ (mkStr (r.dropLast.map Char.ofNat))
        else .other
      | none => .other

/-- The framing `negotiation` (`src/internal/scopedGit.ts`) accepts: every byte belongs to a packet,
    and a payload is never empty. -/
def lexPackets : Nat → List Nat → Option (List PktLine)
  | _, [] => some []
  | fuel + 1, b0 :: b1 :: b2 :: b3 :: rest =>
    match headerLength b0 b1 b2 b3 with
    | none => none
    | some n =>
      if n = 0 then (lexPackets fuel rest).map (PktLine.flush :: ·)
      else if n < 5 then none
      else if rest.length < n - 4 then none
      else (lexPackets fuel (rest.drop (n - 4))).map (lexLine (rest.take (n - 4)) :: ·)
  | _, _ => none

def capBytes : Cap → List Nat
  | .sideBand64k => ascii " side-band-64k"
  | .ofsDelta => ascii " ofs-delta"

def renderLine : PktLine → List Nat
  | .flush => frame1 none
  | .want sha caps => frame1 (some (ascii "want " ++ ascii sha ++ caps.flatMap capBytes ++ [0x0A]))
  | .done => frame1 (some (ascii "done\n"))
  | _ => []

def answerPackets (bytes : List Nat) : String :=
  let r := parsePackets (bytes.length + 1) bytes
  let pkts := r.1.map fun
    | none => "f"
    | some p => toHex p
  bit r.2 ++ " " ++ (if pkts.isEmpty then "-" else String.intercalate "," pkts)

def answerNegotiation (tip body : List Nat) : String :=
  match lexPackets (body.length + 1) body with
  | none => "none"
  | some pkts =>
    match negotiation (mkStr (tip.map Char.ofNat)) pkts with
    | none => "none"
    | some out => toHex (out.flatMap renderLine)

def outcomeName : SendOutcome → String
  | .redirect => "redirect"
  | .failure => "failure"
  | .success => "success"

def gateName : RemoteGate → String
  | .notFound => "notFound"
  | .unavailable => "unavailable"
  | .read => "read"

def allSome : List (Option (List Nat)) → Option (List (List Nat))
  | [] => some []
  | none :: _ => none
  | some x :: xs => (allSome xs).map (x :: ·)

def answer (line : String) : String :=
  match splitSpaces line.toList with
  | ['B'] :: [w] =>
    match parseHex 4 w with
    | some units => bit (validBranch (units.map Nat.toUInt16))
    | none => "error"
  | ['R'] :: [w] =>
    match parseHex 4 w with
    | some units => bit (validRepo (units.map Nat.toUInt16))
    | none => "error"
  | ['P'] :: [w] =>
    match parseHex 2 w with
    | some bytes => answerPackets bytes
    | none => "error"
  | ['N'] :: [t, w] =>
    match parseHex 2 t, parseHex 2 w with
    | some tip, some body => answerNegotiation tip body
    | _, _ => "error"
  | ['A'] :: cap :: chunks =>
    match parseHex 8 cap, allSome (chunks.map (parseHex 2)) with
    | some [max], some cs =>
      let r := readAtMost max cs []
      bit r.2 ++ " " ++ toHex r.1
    | _, _ => "error"
  | ['S'] :: [w] =>
    match parseHex 4 w with
    | some [status] => outcomeName (sendOutcome status) ++ " " ++ gateName (remoteGate status)
    | _ => "error"
  | ['C'] :: [w] =>
    match parseHex 2 w with
    | some bytes => bit (problemCodeOk bytes)
    | none => "error"
  | _ => "error"

end Oracle

def main (args : List String) : IO UInt32 := do
  match args with
  | [path] =>
    let lines ← IO.FS.lines path
    let out ← IO.getStdout
    for line in lines do
      out.putStrLn (Oracle.answer line)
    out.flush
    return 0
  | _ =>
    IO.eprintln "usage: oracle <vectors-file>"
    return 2
