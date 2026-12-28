/-
  Sanity witnesses for `validBranch`, `validRepo` and `negotiation`: the models are neither
  vacuously true nor vacuously false.
-/
import CodeStorageFormal.Branch
import CodeStorageFormal.Repo
import CodeStorageFormal.Negotiation

namespace CodeStorageFormal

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

/-- Non-vacuity: `a/b` is a valid repository path, and `a/..` is not. -/
theorem validRepo_ok : validRepo [0x61, chSlash, 0x62] = true := by decide
theorem validRepo_rejects_dotdot : validRepo [0x61, chSlash, chDot, chDot] = false := by decide

/-- Non-vacuity: a negotiation for the tip succeeds, and its `have` is stripped. -/
theorem negotiation_strips_have (tip sha : String) :
    negotiation tip [.want tip [], .flush, .have_ sha, .done] =
      some [.want tip [], .flush, .done] := by
  simp [negotiation, negotiationAux]

/-! Regression checks: the confinement theorems carry every guarantee their names and docs state. -/

example {r : List CodeUnit} (h : validRepo r = true) : r.getLast? ≠ some chSlash :=
  (validRepo_nonempty_and_no_edge_slash h).2.2

example {b : List CodeUnit} (h : validBranch b = true) :
    ∀ c ∈ scopedRef b, c > 0x20 ∧ c ≠ chDel :=
  fun c hc => ((scopedRef_safe h).2.1 c hc).2.2.2.2

example {b : List CodeUnit} (h : validBranch b = true) :
    ∀ seg ∈ splitSlash (scopedRef b), seg.head? ≠ some chDot ∧ endsWithLock seg = false :=
  fun seg hseg => ((scopedRef_safe h).2.2 seg hseg).2.2.2

end CodeStorageFormal
