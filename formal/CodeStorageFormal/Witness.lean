/-
  Concrete executable sanity witnesses for `validBranch`: the model is neither vacuously true nor vacuously false.
-/
import CodeStorageFormal.Branch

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

end CodeStorageFormal
