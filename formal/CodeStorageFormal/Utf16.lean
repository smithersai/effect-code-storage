/-
  UTF-16 code units and surrogate well-formedness: the exact condition under which JS `encodeURIComponent` succeeds (`src/internal/scopedGit.ts`, `src/CodeStorage.ts`).
-/

namespace CodeStorageFormal

/-! ## 1. UTF-16 Code Units & Surrogate Well-Formedness -/

abbrev CodeUnit := UInt16

def chNul    : CodeUnit := 0x0000
def chLf     : CodeUnit := 0x000A
def chCr     : CodeUnit := 0x000D
def chSpace  : CodeUnit := 0x0020
def chStar   : CodeUnit := 0x002A -- '*'
def chPlus   : CodeUnit := 0x002B -- '+'
def chDash   : CodeUnit := 0x002D -- '-'
def chDot    : CodeUnit := 0x002E -- '.'
def chSlash  : CodeUnit := 0x002F -- '/'
def chColon  : CodeUnit := 0x003A -- ':'
def chQuest  : CodeUnit := 0x003F -- '?'
def chAt     : CodeUnit := 0x0040 -- '@'
def chLBrack : CodeUnit := 0x005B -- '['
def chBSlash : CodeUnit := 0x005C -- '\'
def chCaret  : CodeUnit := 0x005E -- '^'
def chLBrace : CodeUnit := 0x007B -- '{'
def chTilde  : CodeUnit := 0x007E -- '~'
def chDel    : CodeUnit := 0x007F

def isHighSurrogate (u : CodeUnit) : Bool :=
  0xD800 ≤ u && u ≤ 0xDBFF

def isLowSurrogate (u : CodeUnit) : Bool :=
  0xDC00 ≤ u && u ≤ 0xDFFF

/-- Well-formed UTF-16 sequence (no unpaired high or low surrogates),
    exact semantic condition under which JS `encodeURIComponent` succeeds. -/
def validUtf16 : List CodeUnit → Bool
  | [] => true
  | [u] => !isHighSurrogate u && !isLowSurrogate u
  | u :: v :: rest =>
    if isHighSurrogate u then
      isLowSurrogate v && validUtf16 rest
    else
      !isLowSurrogate u && validUtf16 (v :: rest)

theorem validUtf16_singleton_high_false (u : CodeUnit) (h : isHighSurrogate u = true) :
    validUtf16 [u] = false := by
  simp [validUtf16, h]

theorem validUtf16_singleton_low_false (u : CodeUnit) (h : isLowSurrogate u = true) :
    validUtf16 [u] = false := by
  simp [validUtf16, h]

theorem isHighSurrogate_of_lt_ascii (u : CodeUnit) (h : u < 0x80) :
    isHighSurrogate u = false := by
  unfold isHighSurrogate
  have h1 : ¬ (0xD800 ≤ u) := by
    intro hle
    exact absurd (Nat.le_trans hle (Nat.le_of_lt h)) (by decide)
  simp [h1]

theorem isLowSurrogate_of_lt_ascii (u : CodeUnit) (h : u < 0x80) :
    isLowSurrogate u = false := by
  unfold isLowSurrogate
  have h1 : ¬ (0xDC00 ≤ u) := by
    intro hle
    exact absurd (Nat.le_trans hle (Nat.le_of_lt h)) (by decide)
  simp [h1]

theorem validUtf16_unpaired_high_before_ascii (u v : CodeUnit) (rest : List CodeUnit)
    (hu : isHighSurrogate u = true) (hv : v < 0x80) :
    validUtf16 (u :: v :: rest) = false := by
  simp [validUtf16, hu, isLowSurrogate_of_lt_ascii v hv]

theorem validUtf16_pair (hi lo : CodeUnit)
    (hhi : isHighSurrogate hi = true) (hlo : isLowSurrogate lo = true) :
    validUtf16 [hi, lo] = true := by
  simp [validUtf16, hhi, hlo]

theorem validUtf16_ascii : ∀ (xs : List CodeUnit), (∀ u ∈ xs, u < 0x80) → validUtf16 xs = true
  | [], _ => rfl
  | [u], h => by
    have hu := h u (by simp)
    simp [validUtf16, isHighSurrogate_of_lt_ascii u hu, isLowSurrogate_of_lt_ascii u hu]
  | u :: v :: rest, h => by
    have hu := h u (by simp)
    have hrest : ∀ x ∈ v :: rest, x < 0x80 := fun x hx => h x (by simp [hx])
    simp [validUtf16, isHighSurrogate_of_lt_ascii u hu, isLowSurrogate_of_lt_ascii u hu,
      validUtf16_ascii (v :: rest) hrest]

theorem validUtf16_append : ∀ (a b : List CodeUnit),
    validUtf16 a = true → validUtf16 b = true → validUtf16 (a ++ b) = true
  | [], b, _, hb => hb
  | [u], b, ha, hb => by
    simp [validUtf16] at ha
    cases b with
    | nil => simp [validUtf16, ha]
    | cons v rest =>
      simp [validUtf16, ha.1, ha.2, hb]
  | u :: v :: rest, b, ha, hb => by
    simp only [List.cons_append]
    unfold validUtf16 at ha ⊢
    by_cases hhi : isHighSurrogate u = true
    · simp only [hhi, ↓reduceIte, Bool.and_eq_true] at ha ⊢
      exact ⟨ha.1, validUtf16_append rest b ha.2 hb⟩
    · simp only [hhi, Bool.false_eq_true, ↓reduceIte, Bool.and_eq_true] at ha ⊢
      exact ⟨ha.1, validUtf16_append (v :: rest) b ha.2 hb⟩

theorem valid_utf16_append_eq : ∀ (a b : List CodeUnit),
    validUtf16 a = true → validUtf16 (a ++ b) = validUtf16 b
  | [], _, _ => rfl
  | [u], b, ha => by
    simp [validUtf16] at ha
    cases b <;> simp [validUtf16, ha.1, ha.2]
  | u :: v :: rest, b, ha => by
    simp only [List.cons_append, validUtf16] at ha ⊢
    by_cases h : isHighSurrogate u = true
    · simp [h] at ha ⊢
      simp [ha.1, valid_utf16_append_eq rest b ha.2]
    · simp [h] at ha ⊢
      simp [ha.1]
      exact valid_utf16_append_eq (v :: rest) b ha.2

end CodeStorageFormal
