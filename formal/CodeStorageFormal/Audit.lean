/-
  Axiom audit. `#audit_proof` fails the build when a theorem depends on any axiom outside Lean's
  three standard ones (`propext`, `Classical.choice`, `Quot.sound`): a `sorry` (`sorryAx`), a
  `native_decide` (`Lean.ofReduceBool`) or a custom `axiom` anywhere beneath a listed theorem is a
  build error. Every public theorem of the library is listed; private lemmas are covered through
  the public theorems that use them.
-/
import Lean
import CodeStorageFormal.Witness
import CodeStorageFormal.Repo
import CodeStorageFormal.Negotiation
import CodeStorageFormal.PktLine
import CodeStorageFormal.Bounded
import CodeStorageFormal.Client

open Lean Elab Command in
/-- Fails unless every listed theorem depends on standard axioms only. -/
elab "#audit_proof " ids:ident+ : command => do
  for id in ids do
    let name ← liftCoreM <| realizeGlobalConstNoOverloadWithInfo id
    let axioms ← collectAxioms name
    for ax in axioms do
      unless ax == ``propext || ax == ``Classical.choice || ax == ``Quot.sound do
        throwErrorAt id "{name} depends on non-standard axiom {ax}"

namespace CodeStorageFormal

#audit_proof
  validUtf16_singleton_high_false
  validUtf16_singleton_low_false
  isHighSurrogate_of_lt_ascii
  isLowSurrogate_of_lt_ascii
  validUtf16_unpaired_high_before_ascii
  validUtf16_pair
  validUtf16_ascii
  validUtf16_append
  valid_utf16_append_eq
  validBranch_validUtf16
  validBranch_len_bounds
  validBranch_ne_nil
  validBranch_ne_at
  validBranch_no_forbidden_chars
  validBranch_no_control_or_space
  validBranch_no_pkt_framing_chars
  validBranch_no_dotdot
  validBranch_no_reflog
  validBranch_no_double_slash
  validBranch_no_option_injection
  validBranch_boundary_safe
  validBranch_rejects_lone_surrogate
  validBranch_every_segment_confined
  scopedRef_injective
  scopedRef_prefix_confined
  scopedRef_safe
  hasPrefix_eq_true_iff
  containsSublist_eq_true_iff
  splitSlash_ne_nil
  splitSlash_join_roundtrip
  splitSlash_no_slash_in_segments
  splitSlash_head_empty_iff
  splitSlash_no_empty_segments
  splitSlash_append_prefix
  validRepo_validUtf16
  validRepo_no_escape_segments
  validRepo_nonempty_and_no_edge_slash
  namespace_remote_urls_distinct
  negotiation_safe
  negotiation_rejects_other
  validBranch_main_ok
  validBranch_feature_ok
  validBranch_rejects_at
  validBranch_rejects_dotdot
  validBranch_rejects_lock
  validBranch_rejects_dash
  validBranch_rejects_reflog
  validBranch_rejects_nul
  validBranch_rejects_lf
  validBranch_rejects_high_surrogate
  validBranch_rejects_low_surrogate
  validRepo_ok
  validRepo_rejects_dotdot
  negotiation_strips_have
  sendOutcome_success_iff
  sendOutcome_redirect_iff
  remoteGate_read_iff
  remoteGate_read_iff_send_success
  token_lifetime
  token_window
  isCodeTail_printable
  problemCodeOk_bounded
  problemCodeOk_witness
  problemCodeOk_rejects_space
  uriOut_plus
  uriOut_slash
  encoded_path_no_plus
  remote_namespaces_disjoint
  hexDigit_hexChar
  hexDigit_lt
  hexDigit_lowercase_only
  hexDigit_rejects_uppercase
  headerLength_lt
  headerLength_encode
  pkt_cap_roundtrip
  take_length_append
  drop_length_append
  parsePackets_flush
  parsePackets_data
  parsePackets_incomplete_data
  parsePackets_empty_data
  parsePackets_invalid_header
  parsePackets_short_header
  parsePackets_extend
  parsePackets_frame_append
  parsePackets_frame
  parsePackets_frame_cut
  parsePackets_witness
  parsePackets_witness_uppercase
  take_all
  take_append_le
  take_append_short
  readAtMost_bytes
  readAtMost_truncated
  readAtMost_length_le
  readAtMost_chunking_invariant_with_acc
  readAtMost_chunking_invariant
  readAtMost_complete
  encoded_file_acceptance
  accepted_file_is_whole
  file_without_length
  identity_file_acceptance
  file_acceptance_mono
  file_over_limit_rejected
  readAtMost_nested_prefix
  budgetKept_split
  cursor_nonempty_iff
  continuation_requires_cursor
  budgetKept_invariant
  readAtMost_witness
  readAtMost_witness_whole

end CodeStorageFormal
