/-
  Git pkt-line framing: the four-hex-digit length header `headerLength` decodes in
  `src/internal/bounded.ts`, the header `packet` (`src/internal/scopedGit.ts`) and `pkt`
  (`src/GitRemote.ts`) write, and a reference parser for what `readPackets` delivers.
-/

namespace CodeStorageFormal

/-! ## 7. pkt-line Header Codec & Reference Parser -/

/-- One header byte as a digit: exact model of the per-byte decode in `headerLength`
    (`src/internal/bounded.ts`): `0-9` and lowercase `a-f` only. -/
def hexDigit (b : Nat) : Option Nat :=
  if 0x30 ≤ b ∧ b ≤ 0x39 then some (b - 0x30)
  else if 0x61 ≤ b ∧ b ≤ 0x66 then some (b - 0x57)
  else none

/-- The ASCII byte JS `Number.prototype.toString(16)` writes for one digit. -/
def hexChar (d : Nat) : Nat :=
  if d < 10 then 0x30 + d else 0x57 + d

theorem hexDigit_hexChar : ∀ d, d < 16 → hexDigit (hexChar d) = some d := by decide

theorem hexDigit_lt {b d : Nat} (h : hexDigit b = some d) : d < 16 := by
  unfold hexDigit at h
  split at h
  · injection h with h; omega
  · split at h
    · injection h with h; omega
    · cases h

/-- Only `0-9` and lowercase `a-f` decode: uppercase hex, which git never writes, is refused. -/
theorem hexDigit_lowercase_only {b d : Nat} (h : hexDigit b = some d) :
    (0x30 ≤ b ∧ b ≤ 0x39) ∨ (0x61 ≤ b ∧ b ≤ 0x66) := by
  unfold hexDigit at h
  split at h
  · left; assumption
  · split at h
    · right; assumption
    · cases h

theorem hexDigit_rejects_uppercase : ∀ b, b < 0x47 → 0x41 ≤ b → hexDigit b = none := by decide

/-- Exact model of `headerLength` in `src/internal/bounded.ts`: four digits, most significant first. -/
def headerLength (b0 b1 b2 b3 : Nat) : Option Nat :=
  match hexDigit b0, hexDigit b1, hexDigit b2, hexDigit b3 with
  | some d0, some d1, some d2, some d3 => some (((d0 * 16 + d1) * 16 + d2) * 16 + d3)
  | _, _, _, _ => none

/-- A decoded header never exceeds what four hex digits can say. -/
theorem headerLength_lt {b0 b1 b2 b3 n : Nat} (h : headerLength b0 b1 b2 b3 = some n) :
    n < 65536 := by
  unfold headerLength at h
  split at h
  · rename_i d0 d1 d2 d3 h0 h1 h2 h3
    have := hexDigit_lt h0
    have := hexDigit_lt h1
    have := hexDigit_lt h2
    have := hexDigit_lt h3
    injection h with h
    omega
  · cases h

/-- The four header bytes `(n).toString(16).padStart(4, "0")` writes, most significant first. -/
def hx3 (n : Nat) : Nat := hexChar (n / 4096 % 16)
def hx2 (n : Nat) : Nat := hexChar (n / 256 % 16)
def hx1 (n : Nat) : Nat := hexChar (n / 16 % 16)
def hx0 (n : Nat) : Nat := hexChar (n % 16)

/-- Header round trip: the length `packet`/`pkt` write is the length `headerLength` reads back,
    for every length four hex digits can say. -/
theorem headerLength_encode (n : Nat) (h : n < 65536) :
    headerLength (hx3 n) (hx2 n) (hx1 n) (hx0 n) = some n := by
  have m : ∀ k, k % 16 < 16 := fun k => Nat.mod_lt k (by decide)
  unfold headerLength hx3 hx2 hx1 hx0
  rw [hexDigit_hexChar _ (m _), hexDigit_hexChar _ (m _), hexDigit_hexChar _ (m _),
    hexDigit_hexChar _ (m _)]
  show some _ = some n
  congr 1
  omega

/-- `GitRemote.pkt` refuses a payload over `maxPktBytes - 4` (65,516), so the length it writes
    always fits four hex digits and reads back as itself. -/
theorem pkt_cap_roundtrip (payload : Nat) (h : payload ≤ 65520 - 4) :
    headerLength (hx3 (payload + 4)) (hx2 (payload + 4)) (hx1 (payload + 4)) (hx0 (payload + 4)) =
      some (payload + 4) :=
  headerLength_encode (payload + 4) (by omega)

/-- Reference semantics of what `readPackets` (`src/internal/bounded.ts`) delivers from a complete
    byte sequence whose reader never stops: the packets in order (`none` is a flush), and whether a
    malformed header ended the read. A trailing partial packet is not delivered and is not invalid. -/
def parsePackets : Nat → List Nat → List (Option (List Nat)) × Bool
  | fuel + 1, b0 :: b1 :: b2 :: b3 :: rest =>
    match headerLength b0 b1 b2 b3 with
    | none => ([], true)
    | some n =>
      if n = 0 then
        let r := parsePackets fuel rest
        (none :: r.1, r.2)
      else if n < 4 then ([], true)
      else if rest.length < n - 4 then ([], false)
      else
        let r := parsePackets fuel (rest.drop (n - 4))
        (some (rest.take (n - 4)) :: r.1, r.2)
  | _, _ => ([], false)

/-- One pkt-line as bytes: `0000` for a flush, else header then payload. -/
def frame1 : Option (List Nat) → List Nat
  | none => [0x30, 0x30, 0x30, 0x30]
  | some p => hx3 (p.length + 4) :: hx2 (p.length + 4) :: hx1 (p.length + 4) :: hx0 (p.length + 4) :: p

def frame : List (Option (List Nat)) → List Nat
  | [] => []
  | p :: ps => frame1 p ++ frame ps

/-- A packet whose length four hex digits can say. -/
def fits : Option (List Nat) → Prop
  | none => True
  | some p => p.length + 4 < 65536

theorem take_length_append {α : Type} : ∀ (p q : List α), (p ++ q).take p.length = p
  | [], q => by simp
  | x :: p, q => by simp [take_length_append p q]

theorem drop_length_append {α : Type} : ∀ (p q : List α), (p ++ q).drop p.length = q
  | [], q => by simp
  | x :: p, q => by simp [drop_length_append p q]

theorem parsePackets_flush (fuel b0 b1 b2 b3 : Nat) (rest : List Nat)
    (hh : headerLength b0 b1 b2 b3 = some 0) :
    parsePackets (fuel + 1) (b0 :: b1 :: b2 :: b3 :: rest) =
      (none :: (parsePackets fuel rest).1, (parsePackets fuel rest).2) := by
  simp [parsePackets, hh]

theorem parsePackets_data (fuel b0 b1 b2 b3 n : Nat) (rest : List Nat)
    (hh : headerLength b0 b1 b2 b3 = some n) (h4 : 4 ≤ n) (hl : n - 4 ≤ rest.length) :
    parsePackets (fuel + 1) (b0 :: b1 :: b2 :: b3 :: rest) =
      (some (rest.take (n - 4)) :: (parsePackets fuel (rest.drop (n - 4))).1,
        (parsePackets fuel (rest.drop (n - 4))).2) := by
  have h1 : ¬ n = 0 := by omega
  have h2 : ¬ n < 4 := by omega
  have h3 : ¬ rest.length < n - 4 := by omega
  simp only [parsePackets, hh, ite_eq_right h1, ite_eq_right h2, ite_eq_right h3]

/-- A valid length followed by too few payload bytes delivers nothing, without a header error. -/
theorem parsePackets_incomplete_data (fuel b0 b1 b2 b3 n : Nat) (rest : List Nat)
    (hh : headerLength b0 b1 b2 b3 = some n) (h4 : 4 ≤ n) (hl : rest.length < n - 4) :
    parsePackets (fuel + 1) (b0 :: b1 :: b2 :: b3 :: rest) = ([], false) := by
  have h1 : ¬ n = 0 := by omega
  have h2 : ¬ n < 4 := by omega
  simp only [parsePackets, hh, ite_eq_right h1, ite_eq_right h2, ite_eq_left hl]

/-- A length-4 data packet is delivered as an empty payload, distinct from a flush packet. -/
theorem parsePackets_empty_data (fuel b0 b1 b2 b3 : Nat) (rest : List Nat)
    (hh : headerLength b0 b1 b2 b3 = some 4) :
    parsePackets (fuel + 1) (b0 :: b1 :: b2 :: b3 :: rest) =
      (some [] :: (parsePackets fuel rest).1, (parsePackets fuel rest).2) := by
  simpa using parsePackets_data fuel b0 b1 b2 b3 4 rest hh (by omega) (by omega)

/-- A header that is not four lowercase hex digits ends the read as invalid, delivering nothing more. -/
theorem parsePackets_invalid_header (fuel b0 b1 b2 b3 : Nat) (rest : List Nat)
    (hh : headerLength b0 b1 b2 b3 = none) :
    parsePackets (fuel + 1) (b0 :: b1 :: b2 :: b3 :: rest) = ([], true) := by
  simp [parsePackets, hh]

/-- A header naming a length from 1 to 3, shorter than itself, ends the read as invalid. -/
theorem parsePackets_short_header (fuel b0 b1 b2 b3 n : Nat) (rest : List Nat)
    (hh : headerLength b0 b1 b2 b3 = some n) (h0 : 0 < n) (h4 : n < 4) :
    parsePackets (fuel + 1) (b0 :: b1 :: b2 :: b3 :: rest) = ([], true) := by
  have h1 : ¬ n = 0 := by omega
  simp only [parsePackets, hh, ite_eq_right h1, ite_eq_left h4]

/-- Framing round trip: parsing the bytes of any packets that fit recovers exactly those packets,
    flushes included, with no invalid header. -/
theorem parsePackets_frame : ∀ (ps : List (Option (List Nat))) (fuel : Nat),
    (∀ p ∈ ps, fits p) → ps.length < fuel → parsePackets fuel (frame ps) = (ps, false)
  | [], fuel, _, hlen => by
    cases fuel with
    | zero => cases hlen
    | succ k => rfl
  | none :: ps, fuel, hfit, hlen => by
    cases fuel with
    | zero => cases hlen
    | succ k =>
      have hlen' : ps.length < k := by
        have := hlen
        simp only [List.length_cons] at this
        omega
      have ih := parsePackets_frame ps k (fun p hp => hfit p (List.mem_cons_of_mem _ hp)) hlen'
      have hz : headerLength 0x30 0x30 0x30 0x30 = some 0 := by decide
      rw [show frame (none :: ps) = 0x30 :: 0x30 :: 0x30 :: 0x30 :: frame ps from rfl,
        parsePackets_flush k _ _ _ _ _ hz, ih]
  | some p :: ps, fuel, hfit, hlen => by
    cases fuel with
    | zero => cases hlen
    | succ k =>
      have hlen' : ps.length < k := by
        have := hlen
        simp only [List.length_cons] at this
        omega
      have hp : p.length + 4 < 65536 := hfit (some p) (List.mem_cons_self ..)
      have ih := parsePackets_frame ps k (fun q hq => hfit q (List.mem_cons_of_mem _ hq)) hlen'
      have hh := headerLength_encode (p.length + 4) hp
      rw [show frame (some p :: ps) =
          hx3 (p.length + 4) :: hx2 (p.length + 4) :: hx1 (p.length + 4) :: hx0 (p.length + 4) ::
            (p ++ frame ps) from rfl,
        parsePackets_data k _ _ _ _ _ _ hh (by omega) (by rw [List.length_append]; omega),
        Nat.add_sub_cancel, take_length_append, drop_length_append, ih]

/-- Non-vacuity: `0009done\n` then a flush parses to one payload and one flush. -/
theorem parsePackets_witness :
    parsePackets 3 [0x30, 0x30, 0x30, 0x39, 0x64, 0x6F, 0x6E, 0x65, 0x0A, 0x30, 0x30, 0x30, 0x30] =
      ([some [0x64, 0x6F, 0x6E, 0x65, 0x0A], none], false) := by decide

/-- Non-vacuity: an uppercase header (`000A`) is invalid. -/
theorem parsePackets_witness_uppercase :
    parsePackets 2 [0x30, 0x30, 0x30, 0x41, 0x61] = ([], true) := by decide

end CodeStorageFormal
