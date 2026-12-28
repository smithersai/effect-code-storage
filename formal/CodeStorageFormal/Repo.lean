/-
  `validRepo` (`src/CodeStorage.ts`): repository path confinement and default vs ephemeral namespace separation.
-/
import CodeStorageFormal.Split

namespace CodeStorageFormal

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
    r ≠ [] ∧ r.head? ≠ some chSlash ∧ r.getLast? ≠ some chSlash := by
  have hseg := validRepo_no_escape_segments h
  have hnothead : (splitSlash r).head? ≠ some [] := by
    intro hh
    have hmem : [] ∈ splitSlash r := List.mem_of_head? hh
    exact (hseg [] hmem).1 rfl
  have hnotlast : r.getLast? ≠ some chSlash := by
    intro hsl
    have hsplit := splitSlash_append_prefix r [] hsl
    rw [List.append_nil] at hsplit
    have hmem : [] ∈ splitSlash r := by
      rw [hsplit]
      exact List.mem_append.mpr (Or.inr (by simp [splitSlash]))
    exact (hseg [] hmem).1 rfl
  exact ⟨fun hnil => hnothead ((splitSlash_head_empty_iff r).mpr (Or.inl hnil)),
         fun hsl => hnothead ((splitSlash_head_empty_iff r).mpr (Or.inr hsl)),
         hnotlast⟩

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

end CodeStorageFormal
