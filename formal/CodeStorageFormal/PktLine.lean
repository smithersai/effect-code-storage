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

/-- On arbitrary input, extending the byte stream and the fuel can only append deliveries.
    Once a malformed header is observed, even the entire result is fixed. -/
theorem parsePackets_extend (fuel extra : Nat) (bytes tail : List Nat) :
    (parsePackets fuel bytes).1 <+: (parsePackets (fuel + extra) (bytes ++ tail)).1 ∧
    ((parsePackets fuel bytes).2 = true →
      parsePackets (fuel + extra) (bytes ++ tail) = parsePackets fuel bytes) := by
  induction fuel generalizing bytes with
  | zero => simp [parsePackets]
  | succ fuel ih =>
    rw [Nat.succ_add]
    match bytes with
    | [] | [_] | [_, _] | [_, _, _] => simp [parsePackets]
    | a :: b :: c :: d :: rest =>
      simp only [List.cons_append]
      cases hh : headerLength a b c d with
      | none => simp [parsePackets_invalid_header _ _ _ _ _ _ hh]
      | some n =>
        by_cases hz : n = 0
        · subst n
          simp only [parsePackets_flush _ _ _ _ _ _ hh]
          exact ⟨List.cons_prefix_cons.mpr ⟨rfl, (ih rest).1⟩, fun h => by rw [(ih rest).2 h]⟩
        by_cases hs : n < 4
        · simp [parsePackets_short_header _ _ _ _ _ _ _ hh (by omega) hs]
        by_cases hl : rest.length < n - 4
        · rw [parsePackets_incomplete_data _ _ _ _ _ _ _ hh (by omega) hl]
          simp
        have fitsRest : n - 4 ≤ rest.length := by omega
        rw [parsePackets_data fuel _ _ _ _ _ _ hh (by omega) fitsRest,
          parsePackets_data (fuel + extra) _ _ _ _ _ _ hh (by omega) (by rw [List.length_append]; omega),
          List.take_append_of_le_length fitsRest, List.drop_append_of_le_length fitsRest]
        have recResult := ih (rest.drop (n - 4))
        exact ⟨List.cons_prefix_cons.mpr ⟨rfl, recResult.1⟩, fun h => by rw [recResult.2 h]⟩

/-- A complete framed prefix consumes exactly one unit of fuel per packet. The remaining bytes
    can be arbitrary, including an incomplete packet or a malformed header. -/
theorem parsePackets_frame_append (ps : List (Option (List Nat))) (tail : List Nat) (fuel : Nat)
    (hfit : ∀ p ∈ ps, fits p) :
    parsePackets (fuel + ps.length) (frame ps ++ tail) =
      (ps ++ (parsePackets fuel tail).1, (parsePackets fuel tail).2) := by
  induction ps with
  | nil => simp [frame]
  | cons p ps ih =>
    have rest := ih (fun q hq => hfit q (List.mem_cons_of_mem _ hq))
    rw [List.length_cons, ← Nat.add_assoc, frame, List.append_assoc]
    cases p with
    | none =>
      have hz : headerLength 0x30 0x30 0x30 0x30 = some 0 := by decide
      simp only [frame1, List.cons_append, List.nil_append, parsePackets_flush _ _ _ _ _ _ hz, rest]
    | some p =>
      have hp : p.length + 4 < 65536 := hfit (some p) (List.mem_cons_self ..)
      have hh := headerLength_encode (p.length + 4) hp
      simp only [frame1, List.cons_append]
      rw [parsePackets_data _ _ _ _ _ _ _ hh (by omega) (by rw [List.length_append]; omega),
        Nat.add_sub_cancel, take_length_append, drop_length_append, rest]

/-- Framing round trip: parsing the bytes of any packets that fit recovers exactly those packets,
    flushes included, with no invalid header. -/
theorem parsePackets_frame (ps : List (Option (List Nat))) (fuel : Nat)
    (hfit : ∀ p ∈ ps, fits p) (hlen : ps.length < fuel) :
    parsePackets fuel (frame ps) = (ps, false) := by
  have h := parsePackets_frame_append ps [] (fuel - ps.length) hfit
  rw [Nat.sub_add_cancel (Nat.le_of_lt hlen), List.append_nil] at h
  have empty : parsePackets (fuel - ps.length) [] = ([], false) := by
    cases fuel - ps.length <;> rfl
  simpa [empty] using h

/-- Cutting anywhere before the end of the next frame delivers precisely the complete prefix.
    Even a cut inside the four-byte header is clean, regardless of the bytes after the frame. -/
theorem parsePackets_frame_cut (ps : List (Option (List Nat))) (next : Option (List Nat))
    (tail : List Nat) (fuel n : Nat) (hfit : ∀ p ∈ ps, fits p) (hn : fits next)
    (hcut : n < (frame1 next).length) :
    parsePackets (fuel + ps.length)
      ((frame ps ++ (frame1 next ++ tail)).take ((frame ps).length + n)) = (ps, false) := by
  rw [List.take_length_add_append, List.take_append_of_le_length (Nat.le_of_lt hcut),
    parsePackets_frame_append ps _ _ hfit]
  suffices h : parsePackets fuel ((frame1 next).take n) = ([], false) by simp [h]
  cases fuel with
  | zero => rfl
  | succ fuel =>
    cases next with
    | none =>
      match n with
      | 0 | 1 | 2 | 3 => rfl
      | k + 4 => simp [frame1] at hcut; omega
    | some p =>
      match n with
      | 0 | 1 | 2 | 3 => rfl
      | k + 4 =>
        have hp : p.length + 4 < 65536 := hn
        simp only [frame1, List.length_cons] at hcut
        simp only [frame1, List.take_succ_cons]
        exact parsePackets_incomplete_data fuel _ _ _ _ _ _ (headerLength_encode _ hp)
          (by omega) (by rw [List.length_take]; omega)

/-- Non-vacuity: `0009done\n` then a flush parses to one payload and one flush. -/
theorem parsePackets_witness :
    parsePackets 3 [0x30, 0x30, 0x30, 0x39, 0x64, 0x6F, 0x6E, 0x65, 0x0A, 0x30, 0x30, 0x30, 0x30] =
      ([some [0x64, 0x6F, 0x6E, 0x65, 0x0A], none], false) := by decide

/-- Non-vacuity: an uppercase header (`000A`) is invalid. -/
theorem parsePackets_witness_uppercase :
    parsePackets 2 [0x30, 0x30, 0x30, 0x41, 0x61] = ([], true) := by decide

end CodeStorageFormal
