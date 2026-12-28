/-
  CodeStorageFormal

  Formal verification of `@smthrs/effect-code-storage` security and protocol invariants, one module
  per production concern:

    Utf16        UTF-16 surrogate well-formedness, the condition under which JS
                 `encodeURIComponent` succeeds.
    Split        Slash-segment splitting algebra matching JS `String.prototype.split("/")`.
    Branch       `scopedGit.validBranch` confinement and ref-namespace safety under
                 `refs/heads/<branch>`.
    Repo         `CodeStorage.validRepo` path confinement; default vs ephemeral remote URLs.
    Negotiation  `scopedGit.negotiation` state machine: every `have` stripped (no ACK oracle),
                 tip-only `want`s, at least one `want`, unknown commands refused.
    PktLine      pkt-line header codec (`headerLength`, `packet`, `pkt`) and the framing round trip
                 of the reference parser for `readPackets`.
    Bounded      `readAtMost`: prefix correctness, the byte cap, truncation, chunk-split invariance.
    Client       Status gates of credentialed requests, the token lifetime window, provider-code
                 sanitization, and namespace separation across every pair of repositories.
    Witness      Witnesses for `validBranch`, `validRepo` and `negotiation`: the models are neither
                 vacuously true nor false.
    Audit        `#audit_proof`: every public theorem depends on standard axioms only.

  `Oracle.lean` is the executable differential oracle (`lake exe oracle`).

  Zero `sorry`, zero custom axioms, zero `native_decide`.
-/
import CodeStorageFormal.Utf16
import CodeStorageFormal.Split
import CodeStorageFormal.Branch
import CodeStorageFormal.Repo
import CodeStorageFormal.Negotiation
import CodeStorageFormal.PktLine
import CodeStorageFormal.Bounded
import CodeStorageFormal.Client
import CodeStorageFormal.Witness
import CodeStorageFormal.Audit
