/-
  `scopedGit.validBranch` (`src/internal/scopedGit.ts`): ref-namespace confinement of the branch-scoped proxy.
-/
import CodeStorageFormal.Split

namespace CodeStorageFormal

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
    ∀ c ∈ refsHeadsPrefix, c ≠ chNul ∧ c ≠ chLf ∧ c ≠ chCr ∧ c ≠ chSpace ∧
      c > 0x20 ∧ c ≠ chDel := by
  decide

private theorem refsHeadsPrefix_segments_safe :
    ∀ seg ∈ (splitSlash refsHeadsPrefix).dropLast,
      seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot] ∧
      seg.head? ≠ some chDot ∧ endsWithLock seg = false := by
  decide

/-- Full ref-path confinement: `refs/heads/<branch>` for any valid branch has
    well-formed UTF-16, no C0 control, space or DEL code units (so no NUL or framing characters),
    and no empty, `.`, `..`, dot-prefixed, or `.lock`-suffixed segments. -/
theorem scopedRef_safe {b : List CodeUnit} (h : validBranch b = true) :
    validUtf16 (scopedRef b) = true ∧
    (∀ c ∈ scopedRef b, c ≠ chNul ∧ c ≠ chLf ∧ c ≠ chCr ∧ c ≠ chSpace ∧
      c > 0x20 ∧ c ≠ chDel) ∧
    (∀ seg ∈ splitSlash (scopedRef b),
      seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot] ∧
      seg.head? ≠ some chDot ∧ endsWithLock seg = false) := by
  have hpre_utf16 : validUtf16 refsHeadsPrefix = true := by decide
  have hutf16 : validUtf16 (scopedRef b) = true :=
    validUtf16_append refsHeadsPrefix b hpre_utf16 (validBranch_validUtf16 h)
  have hchars : ∀ c ∈ scopedRef b, c ≠ chNul ∧ c ≠ chLf ∧ c ≠ chCr ∧ c ≠ chSpace ∧
      c > 0x20 ∧ c ≠ chDel := by
    intro c hc
    unfold scopedRef at hc
    rcases List.mem_append.mp hc with hpre | hb
    · exact refsHeadsPrefix_no_framing c hpre
    · have ⟨h1, h2, h3, h4⟩ := validBranch_no_pkt_framing_chars h c hb
      exact ⟨h1, h2, h3, h4, validBranch_no_control_or_space h c hb⟩
  have hsegs : ∀ seg ∈ splitSlash (scopedRef b),
      seg ≠ [] ∧ seg ≠ [chDot] ∧ seg ≠ [chDot, chDot] ∧
      seg.head? ≠ some chDot ∧ endsWithLock seg = false := by
    intro seg hseg
    unfold scopedRef at hseg
    have hsplit := splitSlash_append_prefix refsHeadsPrefix b (by decide)
    rw [hsplit] at hseg
    rcases List.mem_append.mp hseg with hpre | hb
    · exact refsHeadsPrefix_segments_safe seg hpre
    · exact validBranch_every_segment_confined h seg hb
  exact ⟨hutf16, hchars, hsegs⟩

end CodeStorageFormal
