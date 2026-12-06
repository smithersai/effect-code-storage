/-
  CodeStorageFormal.lean

  Formal verification of `@smthrs/effect-code-storage` security and protocol invariants:
    1. UTF-16 surrogate well-formedness (`validUtf16`) matching JS `encodeURIComponent`.
    2. Slash-segment splitting algebra (`splitSlash`) matching JS `String.prototype.split("/")`.
    3. `scopedGit.validBranch` confinement & ref-namespace safety invariants
       (rejects "@", "..", "@{", "//", ASCII controls/space/DEL, git meta-chars,
       leading "-" / "/", trailing "/" / ".", dot-prefixed segments, ".lock" segments,
       and unpaired UTF-16 surrogates; guarantees prefix confinement and injectivity
       under `refs/heads/<branch>`).
    4. `CodeStorage.validRepo` path confinement & default vs ephemeral namespace separation.
    5. `scopedGit.negotiation` state-machine safety: strips all `have` lines (eliminating
       ACK oracles), enforces tip-only `want`s, requires at least one `want`, rejects
       unrecognized protocol commands, and forbids capabilities on subsequent `want`s.

  Zero `sorry`, zero custom axioms.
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

/-! ## 2. Sublist Matching & Slash-Splitting Algebra -/

def hasPrefix : List CodeUnit → List CodeUnit → Bool
  | [], _ => true
  | _ :: _, [] => false
  | p :: ps, x :: xs => (p == x) && hasPrefix ps xs

def containsSublist : List CodeUnit → List CodeUnit → Bool
  | xs, p =>
    if hasPrefix p xs then true
    else match xs with
      | [] => false
      | _ :: rest => containsSublist rest p

def hasSuffix (xs suf : List CodeUnit) : Bool :=
  hasPrefix suf.reverse xs.reverse

theorem hasPrefix_eq_true_iff : ∀ (p xs : List CodeUnit),
    hasPrefix p xs = true ↔ ∃ suf, xs = p ++ suf
  | [], xs => ⟨fun _ => ⟨xs, rfl⟩, fun _ => rfl⟩
  | _ :: _, [] => ⟨fun h => by simp [hasPrefix] at h, fun ⟨_, h⟩ => by simp at h⟩
  | p :: ps, x :: xs => by
    simp only [hasPrefix, Bool.and_eq_true, beq_iff_eq, hasPrefix_eq_true_iff]
    constructor
    · rintro ⟨rfl, suf, rfl⟩
      exact ⟨suf, rfl⟩
    · rintro ⟨suf, h⟩
      injection h with h1 h2
      exact ⟨h1.symm, suf, h2⟩

theorem containsSublist_eq_true_iff : ∀ (xs p : List CodeUnit),
    containsSublist xs p = true ↔ ∃ pre suf, xs = pre ++ p ++ suf
  | [], p => by
    unfold containsSublist
    by_cases hp : hasPrefix p [] = true
    · rw [if_pos hp]
      obtain ⟨suf, hsuf⟩ := (hasPrefix_eq_true_iff p []).mp hp
      exact ⟨fun _ => ⟨[], suf, by simpa using hsuf⟩, fun _ => rfl⟩
    · rw [if_neg hp]
      constructor
      · intro h; cases h
      · rintro ⟨pre, suf, h⟩
        cases pre with
        | nil =>
          cases p with
          | nil => exact absurd rfl hp
          | cons _ _ => simp at h
        | cons _ _ => simp at h
  | x :: xs, p => by
    unfold containsSublist
    by_cases hp : hasPrefix p (x :: xs) = true
    · rw [if_pos hp]
      obtain ⟨suf, hsuf⟩ := (hasPrefix_eq_true_iff p (x :: xs)).mp hp
      exact ⟨fun _ => ⟨[], suf, by simpa using hsuf⟩, fun _ => rfl⟩
    · rw [if_neg hp]
      rw [containsSublist_eq_true_iff xs p]
      constructor
      · rintro ⟨pre, suf, h⟩
        exact ⟨x :: pre, suf, by simp [h]⟩
      · rintro ⟨pre, suf, h⟩
        cases pre with
        | nil =>
          have : hasPrefix p (x :: xs) = true := (hasPrefix_eq_true_iff p (x :: xs)).mpr ⟨suf, by simpa using h⟩
          exact absurd this hp
        | cons y pre' =>
          simp only [List.cons_append] at h
          injection h with _ hrest
          exact ⟨pre', suf, hrest⟩

/-- Faithful model of JS `String.prototype.split("/")` preserving empty segments. -/
def splitSlash : List CodeUnit → List (List CodeUnit)
  | [] => [[]]
  | c :: cs =>
    if c == chSlash then
      [] :: splitSlash cs
    else
      match splitSlash cs with
      | [] => [[c]]
      | seg :: rest => (c :: seg) :: rest

theorem splitSlash_ne_nil : ∀ (xs : List CodeUnit), splitSlash xs ≠ []
  | [] => by simp [splitSlash]
  | c :: cs => by
    unfold splitSlash
    split
    · simp
    · cases splitSlash cs <;> simp

theorem splitSlash_join_roundtrip : ∀ (xs : List CodeUnit),
    List.intercalate [chSlash] (splitSlash xs) = xs
  | [] => rfl
  | c :: cs => by
    unfold splitSlash
    by_cases hc : (c == chSlash) = true
    · have hceq : c = chSlash := beq_iff_eq.mp hc
      subst hceq
      simp only [beq_self_eq_true, ↓reduceIte]
      have hne := splitSlash_ne_nil cs
      cases hss : splitSlash cs with
      | nil => exact absurd hss hne
      | cons seg rest =>
        have ih := splitSlash_join_roundtrip cs
        rw [hss] at ih
        simp only [List.intercalate, List.intersperse, List.flatten] at ih ⊢
        simpa using ih
    · have hcf : (c == chSlash) = false := Bool.eq_false_iff.mpr hc
      simp only [hcf, Bool.false_eq_true, ↓reduceIte]
      have hne := splitSlash_ne_nil cs
      cases hss : splitSlash cs with
      | nil => exact absurd hss hne
      | cons seg rest =>
        have ih := splitSlash_join_roundtrip cs
        rw [hss] at ih
        cases rest with
        | nil =>
          simp only [List.intercalate, List.intersperse, List.flatten] at ih ⊢
          simpa using congrArg (List.cons c) ih
        | cons seg2 rest2 =>
          simp only [List.intercalate, List.intersperse, List.flatten] at ih ⊢
          simpa using congrArg (List.cons c) ih

theorem splitSlash_no_slash_in_segments : ∀ (xs : List CodeUnit) (seg : List CodeUnit),
    seg ∈ splitSlash xs → chSlash ∉ seg
  | [], seg, h => by
    simp [splitSlash] at h
    subst h; simp
  | c :: cs, seg, h => by
    unfold splitSlash at h
    by_cases hc : (c == chSlash) = true
    · simp only [hc, ↓reduceIte, List.mem_cons] at h
      rcases h with rfl | hmem
      · simp
      · exact splitSlash_no_slash_in_segments cs seg hmem
    · have hcf : (c == chSlash) = false := Bool.eq_false_iff.mpr hc
      simp only [hcf, Bool.false_eq_true, ↓reduceIte] at h
      have hne := splitSlash_ne_nil cs
      cases hss : splitSlash cs with
      | nil => exact absurd hss hne
      | cons seg0 rest =>
        rw [hss] at h
        rcases List.mem_cons.mp h with rfl | hmem
        · intro hsin
          rcases List.mem_cons.mp hsin with hEq | hInSeg0
          · exact hc (beq_iff_eq.mpr hEq.symm)
          · exact splitSlash_no_slash_in_segments cs seg0 (by simp [hss]) hInSeg0
        · exact splitSlash_no_slash_in_segments cs seg (by simp [hss, hmem])

theorem splitSlash_head_empty_iff : ∀ (xs : List CodeUnit),
    (splitSlash xs).head? = some [] ↔ xs = [] ∨ xs.head? = some chSlash
  | [] => by simp [splitSlash]
  | c :: cs => by
    unfold splitSlash
    by_cases hc : (c == chSlash) = true
    · have hceq : c = chSlash := beq_iff_eq.mp hc
      subst hceq
      simp
    · have hcf : (c == chSlash) = false := Bool.eq_false_iff.mpr hc
      simp only [hcf, Bool.false_eq_true, ↓reduceIte]
      have hne := splitSlash_ne_nil cs
      cases hss : splitSlash cs with
      | nil => exact absurd hss hne
      | cons seg0 rest =>
        simp only [List.head?_cons, Option.some.injEq, reduceCtorEq, false_iff, not_or]
        exact ⟨by simp, fun h => hc (beq_iff_eq.mpr h)⟩

theorem splitSlash_no_empty_segments : ∀ (xs : List CodeUnit),
    xs ≠ [] →
    xs.head? ≠ some chSlash →
    xs.getLast? ≠ some chSlash →
    containsSublist xs [chSlash, chSlash] = false →
    ∀ seg ∈ splitSlash xs, seg ≠ []
  | [], hne, _, _, _ => absurd rfl hne
  | [c], _, hhead, _, _ => by
    intro seg hseg
    have hns : c ≠ chSlash := fun h => hhead (by simp [h])
    have hcf : (c == chSlash) = false := beq_false_of_ne hns
    simp [splitSlash, hcf] at hseg
    subst hseg
    simp
  | c :: d :: rest, _, hhead, hlast, hno2 => by
    have hnc : c ≠ chSlash := fun h => hhead (by simp [h])
    have hnc_beq : (c == chSlash) = false := beq_false_of_ne hnc
    have hsc_beq : (chSlash == c) = false := beq_false_of_ne (Ne.symm hnc)
    have hno2_tail : containsSublist (d :: rest) [chSlash, chSlash] = false := by
      unfold containsSublist at hno2
      have hpre : hasPrefix [chSlash, chSlash] (c :: d :: rest) = false := by
        simp [hasPrefix, hsc_beq]
      simpa [hpre] using hno2
    have hlast_tail : (d :: rest).getLast? ≠ some chSlash := by
      simpa [List.getLast?_cons_cons] using hlast
    by_cases hd : d = chSlash
    · subst hd
      cases rest with
      | nil =>
        exfalso
        exact hlast_tail rfl
      | cons e rest' =>
        have hne_e : e ≠ chSlash := by
          intro he
          subst he
          have : containsSublist (chSlash :: chSlash :: rest') [chSlash, chSlash] = true := by
            simp [containsSublist, hasPrefix]
          rw [this] at hno2_tail
          cases hno2_tail
        have hhead_e : (e :: rest').head? ≠ some chSlash := fun h => hne_e (Option.some.inj h)
        have hlast_e : (e :: rest').getLast? ≠ some chSlash := by
          simpa [List.getLast?_cons_cons] using hlast_tail
        have hse_beq : (chSlash == e) = false := beq_false_of_ne (Ne.symm hne_e)
        have hno2_e : containsSublist (e :: rest') [chSlash, chSlash] = false := by
          unfold containsSublist at hno2_tail
          have hpre : hasPrefix [chSlash, chSlash] (chSlash :: e :: rest') = false := by
            simp [hasPrefix, hse_beq]
          simpa [hpre] using hno2_tail
        have ih := splitSlash_no_empty_segments (e :: rest') (by simp) hhead_e hlast_e hno2_e
        intro seg hseg
        unfold splitSlash at hseg
        simp only [hnc_beq, Bool.false_eq_true, ↓reduceIte] at hseg
        have hss : splitSlash (chSlash :: e :: rest') = [] :: splitSlash (e :: rest') := by
          simp [splitSlash]
        rw [hss] at hseg
        rcases List.mem_cons.mp hseg with rfl | hmem
        · simp
        · exact ih seg hmem
    · have hhead_tail : (d :: rest).head? ≠ some chSlash := fun h => hd (Option.some.inj h)
      have ih := splitSlash_no_empty_segments (d :: rest) (by simp) hhead_tail hlast_tail hno2_tail
      intro seg hseg
      unfold splitSlash at hseg
      simp only [hnc_beq, Bool.false_eq_true, ↓reduceIte] at hseg
      have hne_ss := splitSlash_ne_nil (d :: rest)
      cases hss : splitSlash (d :: rest) with
      | nil => exact absurd hss hne_ss
      | cons seg0 restSegs =>
        rw [hss] at hseg
        rcases List.mem_cons.mp hseg with rfl | hmem
        · simp
        · exact ih seg (by simp [hss, hmem])

private theorem splitSlash_length_ge_two_of_last_slash :
    ∀ (ys : List CodeUnit), ys.getLast? = some chSlash → 2 ≤ (splitSlash ys).length
  | [], h => by simp at h
  | [a], h => by
    have ha : a = chSlash := Option.some.inj h
    subst ha
    simp [splitSlash]
  | a :: b :: bs, h => by
    have hbl : (b :: bs).getLast? = some chSlash := by
      simpa [List.getLast?_cons_cons] using h
    have ih := splitSlash_length_ge_two_of_last_slash (b :: bs) hbl
    unfold splitSlash
    split
    · simp; omega
    · cases hss : splitSlash (b :: bs) with
      | nil => rw [hss] at ih; simp at ih
      | cons s0 rs0 => rw [hss] at ih; simpa using ih

theorem splitSlash_append_prefix (pre xs : List CodeUnit)
    (hpre_slash : pre.getLast? = some chSlash) :
    splitSlash (pre ++ xs) = (splitSlash pre).dropLast ++ splitSlash xs := by
  induction pre with
  | nil => simp at hpre_slash
  | cons c cs ih =>
    cases cs with
    | nil =>
      have hc : c = chSlash := Option.some.inj hpre_slash
      subst hc
      simp [splitSlash]
    | cons d ds =>
      have hlast : (d :: ds).getLast? = some chSlash := by
        simpa [List.getLast?_cons_cons] using hpre_slash
      have ih' : splitSlash ((d :: ds) ++ xs) = (splitSlash (d :: ds)).dropLast ++ splitSlash xs :=
        ih hlast
      simp only [List.cons_append] at ih' ⊢
      by_cases hc : (c == chSlash) = true
      · have hceq : c = chSlash := beq_iff_eq.mp hc
        subst hceq
        have hlhs : splitSlash (chSlash :: d :: (ds ++ xs)) = [] :: splitSlash (d :: (ds ++ xs)) := by
          simp [splitSlash]
        have hrhs : splitSlash (chSlash :: d :: ds) = [] :: splitSlash (d :: ds) := by
          simp [splitSlash]
        rw [hlhs, hrhs, ih']
        have hne : splitSlash (d :: ds) ≠ [] := splitSlash_ne_nil (d :: ds)
        rw [List.dropLast_cons_of_ne_nil hne]
        rfl
      · have hcf : (c == chSlash) = false := Bool.eq_false_iff.mpr hc
        have hlen : 2 ≤ (splitSlash (d :: ds)).length :=
          splitSlash_length_ge_two_of_last_slash (d :: ds) hlast
        cases hss : splitSlash (d :: ds) with
        | nil => rw [hss] at hlen; simp at hlen
        | cons s0 rs0 =>
          cases rs0 with
          | nil => rw [hss] at hlen; simp at hlen
          | cons s1 rs1 =>
            rw [hss] at ih'
            have hdrop : (s0 :: s1 :: rs1).dropLast = s0 :: (s1 :: rs1).dropLast :=
              List.dropLast_cons_of_ne_nil (by simp)
            rw [hdrop] at ih'
            have hlhs : splitSlash (c :: d :: (ds ++ xs)) =
                (c :: s0) :: ((s1 :: rs1).dropLast ++ splitSlash xs) := by
              conv => lhs; unfold splitSlash
              simp only [hcf, Bool.false_eq_true, ↓reduceIte, ih']
              rfl
            have hrhs : splitSlash (c :: d :: ds) = (c :: s0) :: s1 :: rs1 := by
              conv => lhs; unfold splitSlash
              simp only [hcf, Bool.false_eq_true, ↓reduceIte, hss]
            rw [hlhs, hrhs]
            conv => rhs; rw [List.dropLast_cons_of_ne_nil (by simp)]
            rfl

/-! ## 3. `scopedGit.validBranch` & Ref-Namespace Confinement -/

/-- Exact character-class exclusion from `src/internal/scopedGit.ts`:
    `/[\x00-\x20\x7f~^:?*[\\]/` -/
def isForbiddenBranchChar (c : CodeUnit) : Bool :=
  c ≤ 0x20 || c == chDel || c == chTilde || c == chCaret || c == chColon ||
    c == chQuest || c == chStar || c == chLBrack || c == chBSlash

/-- `".lock"` as UTF-16 code units. -/
def lockSuffix : List CodeUnit :=
  [0x2E, 0x6C, 0x6F, 0x63, 0x6B]

/-- `"refs/heads/"` as UTF-16 code units. -/
def refsHeadsPrefix : List CodeUnit :=
  [0x72, 0x65, 0x66, 0x73, 0x2F, 0x68, 0x65, 0x61, 0x64, 0x73, 0x2F]

def endsWithLock (seg : List CodeUnit) : Bool :=
  hasSuffix seg lockSuffix

/-- Exact formal model of `scopedGit.validBranch` in `src/internal/scopedGit.ts`. -/
def validBranch (b : List CodeUnit) : Bool :=
  validUtf16 b &&
  (0 < b.length) &&
  (b.length ≤ 255) &&
  (b != [chAt]) &&
  b.all (fun c => !isForbiddenBranchChar c) &&
  !containsSublist b [chDot, chDot] &&
  !containsSublist b [chAt, chLBrace] &&
  !containsSublist b [chSlash, chSlash] &&
  (b.head? != some chDash) &&
  (b.head? != some chSlash) &&
  (b.getLast? != some chSlash) &&
  (b.getLast? != some chDot) &&
  (splitSlash b).all (fun seg => (seg.head? != some chDot) && !endsWithLock seg)

/-- Branch-scoped full Git ref name synthesized by `GitProxy.uploadPack`. -/
def scopedRef (b : List CodeUnit) : List CodeUnit :=
  refsHeadsPrefix ++ b

theorem validBranch_validUtf16 {b : List CodeUnit} (h : validBranch b = true) :
    validUtf16 b = true := by
  unfold validBranch at h
  simp only [Bool.and_eq_true] at h
  exact h.1.1.1.1.1.1.1.1.1.1.1.1

theorem validBranch_len_bounds {b : List CodeUnit} (h : validBranch b = true) :
    1 ≤ b.length ∧ b.length ≤ 255 := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨h.1.1.1.1.1.1.1.1.1.1.1.2, h.1.1.1.1.1.1.1.1.1.1.2⟩

theorem validBranch_ne_nil {b : List CodeUnit} (h : validBranch b = true) : b ≠ [] := by
  have ⟨h1, _⟩ := validBranch_len_bounds h
  intro hnil
  subst hnil
  simp at h1

theorem validBranch_ne_at {b : List CodeUnit} (h : validBranch b = true) : b ≠ [chAt] := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, bne_iff_ne] at h
  exact h.1.1.1.1.1.1.1.1.1.2

theorem validBranch_no_forbidden_chars {b : List CodeUnit} (h : validBranch b = true) :
    ∀ c ∈ b, isForbiddenBranchChar c = false := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, List.all_eq_true, Bool.not_eq_true'] at h
  exact h.1.1.1.1.1.1.1.1.2

theorem validBranch_no_control_or_space {b : List CodeUnit} (h : validBranch b = true) :
    ∀ c ∈ b, c > 0x20 ∧ c ≠ chDel := by
  intro c hc
  have hnf := validBranch_no_forbidden_chars h c hc
  unfold isForbiddenBranchChar at hnf
  simp only [Bool.or_eq_false_iff, decide_eq_false_iff_not, beq_eq_false_iff_ne] at hnf
  have hgt : c > 0x20 := Nat.lt_of_not_ge hnf.1.1.1.1.1.1.1.1
  have hndel : c ≠ chDel := hnf.1.1.1.1.1.1.1.2
  exact ⟨hgt, hndel⟩

theorem validBranch_no_pkt_framing_chars {b : List CodeUnit} (h : validBranch b = true) :
    ∀ c ∈ b, c ≠ chNul ∧ c ≠ chLf ∧ c ≠ chCr ∧ c ≠ chSpace := by
  intro c hc
  have ⟨hgt, _⟩ := validBranch_no_control_or_space h c hc
  refine ⟨?_, ?_, ?_, ?_⟩ <;> intro heq <;> subst heq <;> exact absurd hgt (by decide)

theorem validBranch_no_dotdot {b : List CodeUnit} (h : validBranch b = true) :
    containsSublist b [chDot, chDot] = false := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, Bool.not_eq_true'] at h
  exact h.1.1.1.1.1.1.1.2

theorem validBranch_no_reflog {b : List CodeUnit} (h : validBranch b = true) :
    containsSublist b [chAt, chLBrace] = false := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, Bool.not_eq_true'] at h
  exact h.1.1.1.1.1.1.2

theorem validBranch_no_double_slash {b : List CodeUnit} (h : validBranch b = true) :
    containsSublist b [chSlash, chSlash] = false := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, Bool.not_eq_true'] at h
  exact h.1.1.1.1.1.2

theorem validBranch_no_option_injection {b : List CodeUnit} (h : validBranch b = true) :
    b.head? ≠ some chDash := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, bne_iff_ne] at h
  exact h.1.1.1.1.2

theorem validBranch_boundary_safe {b : List CodeUnit} (h : validBranch b = true) :
    b.head? ≠ some chSlash ∧ b.getLast? ≠ some chSlash ∧ b.getLast? ≠ some chDot := by
  unfold validBranch at h
  simp only [Bool.and_eq_true, bne_iff_ne] at h
  exact ⟨h.1.1.1.2, h.1.1.2, h.1.2⟩

theorem validBranch_rejects_lone_surrogate (u : CodeUnit)
    (hs : isHighSurrogate u = true ∨ isLowSurrogate u = true) :
    validBranch [u] = false := by
  cases hs with
  | inl hhi => simp [validBranch, validUtf16_singleton_high_false u hhi]
  | inr hlo => simp [validBranch, validUtf16_singleton_low_false u hlo]

theorem validBranch_every_segment_confined {b : List CodeUnit} (h : validBranch b = true) :
    ∀ seg ∈ splitSlash b,
      seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot] ∧
      seg.head? ≠ some chDot ∧ endsWithLock seg = false := by
  have hne := validBranch_ne_nil h
  have ⟨hhs, hls, _⟩ := validBranch_boundary_safe h
  have hno2 := validBranch_no_double_slash h
  have hall : ∀ seg ∈ splitSlash b, seg.head? ≠ some chDot ∧ endsWithLock seg = false := by
    unfold validBranch at h
    simp only [Bool.and_eq_true, List.all_eq_true, bne_iff_ne, Bool.not_eq_true'] at h
    exact h.2
  intro seg hseg
  have hseg_ne := splitSlash_no_empty_segments b hne hhs hls hno2 seg hseg
  have ⟨hndot, hnlock⟩ := hall seg hseg
  refine ⟨hseg_ne, ?_, ?_, hndot, hnlock⟩
  · intro heq; subst heq; exact hndot rfl
  · intro heq; subst heq; exact hndot rfl

/-- Ref-namespace injectivity: distinct branch names never alias to the same `refs/heads/` ref. -/
theorem scopedRef_injective {b1 b2 : List CodeUnit} (h : scopedRef b1 = scopedRef b2) :
    b1 = b2 := by
  unfold scopedRef at h
  exact List.append_cancel_left h

/-- Prefix confinement: every synthesized scoped ref starts verbatim with `refs/heads/`. -/
theorem scopedRef_prefix_confined (b : List CodeUnit) :
    (scopedRef b).take refsHeadsPrefix.length = refsHeadsPrefix := by
  unfold scopedRef
  simp

private theorem refsHeadsPrefix_no_framing :
    ∀ c ∈ refsHeadsPrefix, c ≠ chNul ∧ c ≠ chLf ∧ c ≠ chCr ∧ c ≠ chSpace := by
  decide

private theorem refsHeadsPrefix_segments_safe :
    ∀ seg ∈ (splitSlash refsHeadsPrefix).dropLast,
      seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot] := by
  decide

/-- Full ref-path confinement: `refs/heads/<branch>` for any valid branch has
    well-formed UTF-16, zero control/framing/NUL bytes, and zero path-escape segments
    (no empty, `.`, `..`, dot-prefixed, or `.lock` segments). -/
theorem scopedRef_safe {b : List CodeUnit} (h : validBranch b = true) :
    validUtf16 (scopedRef b) = true ∧
    (∀ c ∈ scopedRef b, c ≠ chNul ∧ c ≠ chLf ∧ c ≠ chCr ∧ c ≠ chSpace) ∧
    (∀ seg ∈ splitSlash (scopedRef b),
      seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot]) := by
  have hpre_utf16 : validUtf16 refsHeadsPrefix = true := by decide
  have hutf16 : validUtf16 (scopedRef b) = true :=
    validUtf16_append refsHeadsPrefix b hpre_utf16 (validBranch_validUtf16 h)
  have hchars : ∀ c ∈ scopedRef b, c ≠ chNul ∧ c ≠ chLf ∧ c ≠ chCr ∧ c ≠ chSpace := by
    intro c hc
    unfold scopedRef at hc
    rcases List.mem_append.mp hc with hpre | hb
    · exact refsHeadsPrefix_no_framing c hpre
    · exact validBranch_no_pkt_framing_chars h c hb
  have hsegs : ∀ seg ∈ splitSlash (scopedRef b), seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot] := by
    intro seg hseg
    unfold scopedRef at hseg
    have hsplit := splitSlash_append_prefix refsHeadsPrefix b (by decide)
    rw [hsplit] at hseg
    rcases List.mem_append.mp hseg with hpre | hb
    · exact refsHeadsPrefix_segments_safe seg hpre
    · have ⟨h1, h2, h3, _, _⟩ := validBranch_every_segment_confined h seg hb
      exact ⟨h1, h2, h3⟩
  exact ⟨hutf16, hchars, hsegs⟩

/-! ## 4. `CodeStorage.validRepo` & Default vs Ephemeral Namespace Separation -/

/-- Exact formal model of `validRepo` in `src/CodeStorage.ts`. -/
def validRepo (r : List CodeUnit) : Bool :=
  validUtf16 r &&
  (splitSlash r).all (fun seg => seg != [] && seg != [chDot] && seg != [chDot, chDot])

theorem validRepo_validUtf16 {r : List CodeUnit} (h : validRepo r = true) :
    validUtf16 r = true := by
  unfold validRepo at h
  simp only [Bool.and_eq_true] at h
  exact h.1

theorem validRepo_no_escape_segments {r : List CodeUnit} (h : validRepo r = true) :
    ∀ seg ∈ splitSlash r, seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot] := by
  unfold validRepo at h
  simp only [Bool.and_eq_true, List.all_eq_true, bne_iff_ne] at h
  intro seg hseg
  have hs := h.2 seg hseg
  exact ⟨hs.1.1, hs.1.2, hs.2⟩

theorem validRepo_nonempty_and_no_edge_slash {r : List CodeUnit} (h : validRepo r = true) :
    r ≠ [] ∧ r.head? ≠ some chSlash := by
  have hseg := validRepo_no_escape_segments h
  have hnothead : (splitSlash r).head? ≠ some [] := by
    intro hh
    have hmem : [] ∈ splitSlash r := List.mem_of_head? hh
    exact (hseg [] hmem).1 rfl
  exact ⟨fun hnil => hnothead ((splitSlash_head_empty_iff r).mpr (Or.inl hnil)),
         fun hsl => hnothead ((splitSlash_head_empty_iff r).mpr (Or.inr hsl))⟩

/-- `".git"` as UTF-16 code units. -/
def dotGitSuffix : List CodeUnit :=
  [0x2E, 0x67, 0x69, 0x74]

/-- `"+ephemeral.git"` as UTF-16 code units. -/
def ephemeralGitSuffix : List CodeUnit :=
  [0x2B, 0x65, 0x70, 0x68, 0x65, 0x6D, 0x65, 0x72, 0x61, 0x6C, 0x2E, 0x67, 0x69, 0x74]

def defaultRemoteSuffix (r : List CodeUnit) : List CodeUnit :=
  r ++ dotGitSuffix

def ephemeralRemoteSuffix (r : List CodeUnit) : List CodeUnit :=
  r ++ ephemeralGitSuffix

/-- For any single repository `r`, its default and ephemeral git remote URLs are strictly distinct. -/
theorem namespace_remote_urls_distinct (r : List CodeUnit) :
    defaultRemoteSuffix r ≠ ephemeralRemoteSuffix r := by
  intro heq
  have hlen := congrArg List.length heq
  simp [defaultRemoteSuffix, ephemeralRemoteSuffix, dotGitSuffix, ephemeralGitSuffix] at hlen

/-! ## 5. `scopedGit.negotiation` State Machine Safety -/

inductive Cap where
  | sideBand64k
  | ofsDelta
  deriving DecidableEq, Repr

inductive PktLine where
  | flush
  | want (sha : String) (caps : List Cap)
  | have_ (sha : String)
  | done
  | other
  deriving DecidableEq, Repr

def PktLine.isHave : PktLine → Bool
  | .have_ _ => true
  | _ => false

inductive Phase where
  | want
  | have_
  | end_
  deriving DecidableEq, Repr

/-- Exact packet-level transition model of `scopedGit.negotiation` in `src/internal/scopedGit.ts`. -/
def negotiationAux (tip : String) (phase : Phase) (wants : Nat) (acc : List PktLine) :
    List PktLine → Option (List PktLine)
  | [] =>
    match phase with
    | .end_ => some acc.reverse
    | _ => none
  | pkt :: rest =>
    match phase with
    | .end_ => none
    | .want =>
      match pkt with
      | .flush =>
        if wants == 0 then none
        else negotiationAux tip .have_ wants (.flush :: acc) rest
      | .want sha caps =>
        if sha != tip || (wants > 0 && !caps.isEmpty) then none
        else negotiationAux tip .want (wants + 1) (.want sha caps :: acc) rest
      | _ => none
    | .have_ =>
      match pkt with
      | .flush => negotiationAux tip .end_ wants (.flush :: acc) rest
      | .done => negotiationAux tip .end_ wants (.done :: acc) rest
      | .have_ _ => negotiationAux tip .have_ wants acc rest -- stripped!
      | _ => none

def negotiation (tip : String) (pkts : List PktLine) : Option (List PktLine) :=
  negotiationAux tip .want 0 [] pkts

private theorem negotiationAux_invariants (tip : String) :
    ∀ (pkts : List PktLine) (phase : Phase) (wants : Nat) (acc out : List PktLine),
      negotiationAux tip phase wants acc pkts = some out →
      (phase ≠ .want → wants > 0) →
      (∀ p ∈ acc, p.isHave = false) →
      (∀ sha caps, PktLine.want sha caps ∈ acc → sha = tip) →
      (wants > 0 → ∃ caps, PktLine.want tip caps ∈ acc) →
      (∀ p ∈ out, p.isHave = false) ∧
      (∀ sha caps, PktLine.want sha caps ∈ out → sha = tip) ∧
      (∃ caps, PktLine.want tip caps ∈ out)
  | [], phase, wants, acc, out, h, hph, hnohave, htip, hw => by
    cases phase with
    | want => simp [negotiationAux] at h
    | have_ => simp [negotiationAux] at h
    | end_ =>
      simp only [negotiationAux, Option.some.injEq] at h
      subst h
      refine ⟨?_, ?_, ?_⟩
      · intro p hp
        exact hnohave p (List.mem_reverse.mp hp)
      · intro sha caps hmem
        exact htip sha caps (List.mem_reverse.mp hmem)
      · obtain ⟨caps, hcaps⟩ := hw (hph (by decide))
        exact ⟨caps, List.mem_reverse.mpr hcaps⟩
  | pkt :: rest, phase, wants, acc, out, h, hph, hnohave, htip, hw => by
    cases phase with
    | end_ => simp [negotiationAux] at h
    | want =>
      cases pkt with
      | flush =>
        simp only [negotiationAux] at h
        by_cases h0 : (wants == 0) = true
        · simp [h0] at h
        · simp only [h0, Bool.false_eq_true, ↓reduceIte] at h
          have hwpos : wants > 0 := Nat.pos_of_ne_zero (fun hz => h0 (by simp [hz]))
          refine negotiationAux_invariants tip rest .have_ wants (.flush :: acc) out h
            (fun _ => hwpos) ?_ ?_ ?_
          · intro p hp
            rcases List.mem_cons.mp hp with rfl | hmem
            · rfl
            · exact hnohave p hmem
          · intro sha caps hmem
            rcases List.mem_cons.mp hmem with hEq | hmem
            · cases hEq
            · exact htip sha caps hmem
          · intro _
            obtain ⟨caps, hcaps⟩ := hw hwpos
            exact ⟨caps, List.mem_cons_of_mem _ hcaps⟩
      | want sha caps =>
        simp only [negotiationAux] at h
        by_cases hbad : ((sha != tip) || (decide (wants > 0) && !caps.isEmpty)) = true
        · simp [hbad] at h
        · simp only [hbad, Bool.false_eq_true, ↓reduceIte] at h
          have hsha : sha = tip := by
            simp only [Bool.or_eq_true, bne_iff_ne, not_or] at hbad
            exact Classical.byContradiction hbad.1
          rw [hsha] at h
          refine negotiationAux_invariants tip rest .want (wants + 1) (.want tip caps :: acc) out h
            (fun hne => absurd rfl hne) ?_ ?_ ?_
          · intro p hp
            rcases List.mem_cons.mp hp with rfl | hmem
            · rfl
            · exact hnohave p hmem
          · intro s c hmem
            rcases List.mem_cons.mp hmem with hEq | hmem
            · cases hEq; rfl
            · exact htip s c hmem
          · intro _
            exact ⟨caps, List.mem_cons_self⟩
      | have_ _ => simp [negotiationAux] at h
      | done => simp [negotiationAux] at h
      | other => simp [negotiationAux] at h
    | have_ =>
      cases pkt with
      | flush =>
        simp only [negotiationAux] at h
        refine negotiationAux_invariants tip rest .end_ wants (.flush :: acc) out h
          (fun _ => hph (by decide)) ?_ ?_ ?_
        · intro p hp
          rcases List.mem_cons.mp hp with rfl | hmem
          · rfl
          · exact hnohave p hmem
        · intro sha caps hmem
          rcases List.mem_cons.mp hmem with hEq | hmem
          · cases hEq
          · exact htip sha caps hmem
        · intro hwpos
          obtain ⟨caps, hcaps⟩ := hw hwpos
          exact ⟨caps, List.mem_cons_of_mem _ hcaps⟩
      | done =>
        simp only [negotiationAux] at h
        refine negotiationAux_invariants tip rest .end_ wants (.done :: acc) out h
          (fun _ => hph (by decide)) ?_ ?_ ?_
        · intro p hp
          rcases List.mem_cons.mp hp with rfl | hmem
          · rfl
          · exact hnohave p hmem
        · intro sha caps hmem
          rcases List.mem_cons.mp hmem with hEq | hmem
          · cases hEq
          · exact htip sha caps hmem
        · intro hwpos
          obtain ⟨caps, hcaps⟩ := hw hwpos
          exact ⟨caps, List.mem_cons_of_mem _ hcaps⟩
      | have_ _ =>
        simp only [negotiationAux] at h
        exact negotiationAux_invariants tip rest .have_ wants acc out h hph hnohave htip hw
      | want _ _ => simp [negotiationAux] at h
      | other => simp [negotiationAux] at h

/-- ACK-oracle elimination, tip confinement, and non-empty want guarantee for `scopedGit.negotiation`. -/
theorem negotiation_safe {tip : String} {pkts out : List PktLine}
    (h : negotiation tip pkts = some out) :
    (∀ p ∈ out, p.isHave = false) ∧
    (∀ sha caps, PktLine.want sha caps ∈ out → sha = tip) ∧
    (∃ caps, PktLine.want tip caps ∈ out) :=
  negotiationAux_invariants tip pkts .want 0 [] out h
    (fun hne => absurd rfl hne)
    (fun _ hp => by cases hp)
    (fun _ _ hp => by cases hp)
    (fun hw => absurd hw (by decide))

private theorem negotiationAux_rejects_other (tip : String) :
    ∀ (pkts : List PktLine) (phase : Phase) (wants : Nat) (acc : List PktLine),
      PktLine.other ∈ pkts → negotiationAux tip phase wants acc pkts = none
  | [], _, _, _, h => by cases h
  | pkt :: rest, phase, wants, acc, h => by
    rcases List.mem_cons.mp h with rfl | hmem
    · cases phase <;> rfl
    · cases phase with
      | end_ => rfl
      | want =>
        cases pkt with
        | flush =>
          simp only [negotiationAux]
          split
          · rfl
          · exact negotiationAux_rejects_other tip rest .have_ wants (.flush :: acc) hmem
        | want sha caps =>
          simp only [negotiationAux]
          split
          · rfl
          · exact negotiationAux_rejects_other tip rest .want (wants + 1) (.want sha caps :: acc) hmem
        | have_ _ => rfl
        | done => rfl
        | other => rfl
      | have_ =>
        cases pkt with
        | flush => exact negotiationAux_rejects_other tip rest .end_ wants (.flush :: acc) hmem
        | done => exact negotiationAux_rejects_other tip rest .end_ wants (.done :: acc) hmem
        | have_ _ => exact negotiationAux_rejects_other tip rest .have_ wants acc hmem
        | want _ _ => rfl
        | other => rfl

/-- Any unrecognized command (`shallow`, `deepen`, `filter`, etc.) is rejected. -/
theorem negotiation_rejects_other {tip : String} {pkts : List PktLine}
    (h : PktLine.other ∈ pkts) :
    negotiation tip pkts = none :=
  negotiationAux_rejects_other tip pkts .want 0 [] h

/-! ## 6. Concrete Executable Sanity Witness Proofs -/

theorem validBranch_main_ok : validBranch [0x6D, 0x61, 0x69, 0x6E] = true := by decide
theorem validBranch_feature_ok : validBranch [0x66, 0x65, 0x61, 0x74, 0x2F, 0x76, 0x32] = true := by decide
theorem validBranch_rejects_at : validBranch [chAt] = false := by decide
theorem validBranch_rejects_dotdot : validBranch [0x61, chDot, chDot, 0x62] = false := by decide
theorem validBranch_rejects_lock : validBranch ([0x66, 0x6F, 0x6F] ++ lockSuffix) = false := by decide
theorem validBranch_rejects_dash : validBranch [chDash, 0x66] = false := by decide
theorem validBranch_rejects_reflog : validBranch [0x6D, chAt, chLBrace, 0x30, 0x7D] = false := by decide
theorem validBranch_rejects_nul : validBranch [0x61, chNul, 0x62] = false := by decide
theorem validBranch_rejects_lf : validBranch [0x61, chLf, 0x62] = false := by decide
theorem validBranch_rejects_high_surrogate : validBranch [0xD800] = false := by decide
theorem validBranch_rejects_low_surrogate : validBranch [0xDC00] = false := by decide

end CodeStorageFormal
