/-
  Effect client invariants: which HTTP statuses let a credentialed answer be read
  (`src/internal/redirects.ts`, `src/CodeStorage.ts`, `src/GitRemote.ts`, `src/GitProxy.ts`), the
  token lifetime window (`src/CodeStorage.ts`, `src/internal/token.ts`), which provider codes may
  reach an error (`problemCode` in `src/CodeStorage.ts`), and separation of the default and
  `+ephemeral` git remote namespaces across every pair of repositories.
-/
import CodeStorageFormal.Repo

namespace CodeStorageFormal

/-! ## 9. Effect Client Invariants -/

inductive SendOutcome where
  | redirect
  | failure
  | success
  deriving DecidableEq, Repr

/-- Exact model of the status gate in `send` (`src/CodeStorage.ts`) with `isRedirect`
    (`src/internal/redirects.ts`): a 3xx, or the status 0 a browser gives an opaque redirect, is a
    refused redirect; any other status over 299 is a failure. -/
def sendOutcome (status : Nat) : SendOutcome :=
  if status = 0 ∨ (300 ≤ status ∧ status < 400) then .redirect
  else if 300 ≤ status then .failure
  else .success

/-- A credentialed answer's body is decoded only for statuses 1 to 299. -/
theorem sendOutcome_success_iff (s : Nat) : sendOutcome s = .success ↔ 1 ≤ s ∧ s < 300 := by
  unfold sendOutcome
  split
  · rename_i h
    constructor
    · intro hh; cases hh
    · intro hh; omega
  · split
    · rename_i h1 h2
      constructor
      · intro hh; cases hh
      · intro hh; omega
    · rename_i h1 h2
      constructor
      · intro _; omega
      · intro _; rfl

/-- Every redirect status, the opaque 0 included, is refused: none is followed with a credential. -/
theorem sendOutcome_redirect_iff (s : Nat) :
    sendOutcome s = .redirect ↔ s = 0 ∨ (300 ≤ s ∧ s < 400) := by
  unfold sendOutcome
  split
  · rename_i h
    exact ⟨fun _ => h, fun _ => rfl⟩
  · rename_i h
    split
    · exact ⟨fun hh => (nomatch hh), fun hh => absurd hh h⟩
    · exact ⟨fun hh => (nomatch hh), fun hh => absurd hh h⟩

inductive RemoteGate where
  | notFound
  | unavailable
  | read
  deriving DecidableEq, Repr

/-- Exact model of the status gate in `GitRemote.head` and `GitRemote.ref` (`src/GitRemote.ts`). -/
def remoteGate (status : Nat) : RemoteGate :=
  if status = 401 ∨ status = 403 ∨ status = 404 then .notFound
  else if status = 0 ∨ 300 ≤ status then .unavailable
  else .read

/-- A git remote's answer is parsed only for statuses 1 to 299: an unfollowed redirect, the opaque
    status 0 included, is `unavailable` and never reaches the pkt-line reader. -/
theorem remoteGate_read_iff (s : Nat) : remoteGate s = .read ↔ 1 ≤ s ∧ s < 300 := by
  unfold remoteGate
  split
  · rename_i h
    constructor
    · intro hh; cases hh
    · intro hh; omega
  · split
    · rename_i h1 h2
      constructor
      · intro hh; cases hh
      · intro hh; omega
    · rename_i h1 h2
      constructor
      · intro _; omega
      · intro _; rfl

/-- The two gates agree on what is a readable answer. -/
theorem remoteGate_read_iff_send_success (s : Nat) :
    remoteGate s = .read ↔ sendOutcome s = .success := by
  rw [remoteGate_read_iff, sendOutcome_success_iff]

/-- `tokenTtlSeconds` in `src/CodeStorage.ts`. -/
def tokenTtlSeconds : Nat := 300

/-- `iat`: `Math.floor(now / 1000)` in `send` and `gitRemote` (`src/CodeStorage.ts`). -/
def issuedAt (nowMs : Nat) : Nat := nowMs / 1000

/-- `exp`: `claims.issuedAt + claims.ttlSeconds` in `sign` (`src/internal/token.ts`). -/
def expiresAt (nowMs : Nat) : Nat := issuedAt nowMs + tokenTtlSeconds

/-- Every token lives exactly 300 seconds, under the hour Code Storage allows. -/
theorem token_lifetime (nowMs : Nat) :
    expiresAt nowMs - issuedAt nowMs = 300 ∧ expiresAt nowMs - issuedAt nowMs ≤ 3600 := by
  unfold expiresAt issuedAt tokenTtlSeconds
  omega

/-- A token is never issued in the future, and it expires in the last second of the five minutes
    after the request's clock reading. -/
theorem token_window (nowMs : Nat) :
    issuedAt nowMs * 1000 ≤ nowMs ∧ nowMs + 299000 < expiresAt nowMs * 1000 ∧
      expiresAt nowMs * 1000 ≤ nowMs + 300000 := by
  unfold expiresAt issuedAt tokenTtlSeconds
  omega

def isLowerAscii (c : Nat) : Bool := 0x61 ≤ c && c ≤ 0x7A

def isCodeTail (c : Nat) : Bool := isLowerAscii c || (0x30 ≤ c && c ≤ 0x39) || c == 0x5F

/-- Exact model of the test `/^[a-z][a-z0-9_]{0,63}$/` in `problemCode` (`src/CodeStorage.ts`). -/
def problemCodeOk : List Nat → Bool
  | [] => false
  | c :: cs => isLowerAscii c && decide (cs.length ≤ 63) && cs.all isCodeTail

theorem isCodeTail_printable {c : Nat} (h : isCodeTail c = true) : 0x30 ≤ c ∧ c ≤ 0x7A := by
  simp only [isCodeTail, isLowerAscii, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq,
    beq_iff_eq] at h
  omega

/-- A provider code that reaches an error is an identifier of 1 to 64 characters from
    `[a-z0-9_]`: never free text, whitespace or a control character. -/
theorem problemCodeOk_bounded {s : List Nat} (h : problemCodeOk s = true) :
    1 ≤ s.length ∧ s.length ≤ 64 ∧ ∀ c ∈ s, 0x30 ≤ c ∧ c ≤ 0x7A := by
  cases s with
  | nil => cases h
  | cons c cs =>
    simp only [problemCodeOk, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true] at h
    obtain ⟨⟨h1, h2⟩, h3⟩ := h
    refine ⟨?_, ?_, ?_⟩
    · simp only [List.length_cons]; omega
    · simp only [List.length_cons]; omega
    · intro x hx
      rcases List.mem_cons.mp hx with hxc | hxs
      · subst hxc
        exact isCodeTail_printable (by simp only [isCodeTail, h1, Bool.true_or])
      · exact isCodeTail_printable (h3 x hxs)

theorem problemCodeOk_witness : problemCodeOk [0x6E, 0x6F, 0x74, 0x5F, 0x66, 0x6F, 0x75, 0x6E, 0x64] = true := by
  decide

theorem problemCodeOk_rejects_space : problemCodeOk [0x6E, 0x6F, 0x20, 0x66] = false := by decide

/-- A code unit `encodeURIComponent` can emit: an ASCII letter or digit, one of its unreserved marks
    `-_.!~*'()`, or `%` (ECMA-262 `Encode`; the hex digits of an escape are alphanumerics). -/
def uriOut (c : CodeUnit) : Bool :=
  (0x30 ≤ c && c ≤ 0x39) || (0x41 ≤ c && c ≤ 0x5A) || (0x61 ≤ c && c ≤ 0x7A) ||
    c == 0x2D || c == 0x5F || c == 0x2E || c == 0x21 || c == 0x7E || c == 0x2A || c == 0x27 ||
    c == 0x28 || c == 0x29 || c == 0x25

theorem uriOut_plus : uriOut chPlus = false := by decide

theorem uriOut_slash : uriOut chSlash = false := by decide

/-- A remote path built from `encodeURIComponent` segments joined by `/` holds no `+`. -/
theorem encoded_path_no_plus {p : List CodeUnit}
    (h : ∀ c ∈ p, uriOut c = true ∨ c = chSlash) : ∀ c ∈ p, c ≠ chPlus := by
  intro c hc heq
  subst heq
  rcases h chPlus hc with h1 | h1
  · rw [uriOut_plus] at h1
    cases h1
  · revert h1
    decide

/-- Namespace separation across every pair of repositories: no default remote path (`<p>.git`)
    equals any ephemeral remote path (`<q>+ephemeral.git`), because an encoded path holds no `+`.
    A repository literally named `x+ephemeral` is sent as `x%2Bephemeral.git`. -/
theorem remote_namespaces_disjoint (p q : List CodeUnit) (hp : ∀ c ∈ p, c ≠ chPlus) :
    defaultRemoteSuffix p ≠ ephemeralRemoteSuffix q := by
  intro heq
  unfold defaultRemoteSuffix ephemeralRemoteSuffix at heq
  have hmem : chPlus ∈ q ++ ephemeralGitSuffix := List.mem_append.mpr (Or.inr (by decide))
  rw [← heq] at hmem
  rcases List.mem_append.mp hmem with h | h
  · exact hp chPlus h rfl
  · revert h
    decide

/-- A page ends, returns an opaque cursor, or fails decoding. -/
inductive CursorStep where
  | done
  | more (value : String)
  | invalid
  deriving DecidableEq

def pageStep (more : Bool) (cursor : Option String) : CursorStep :=
  if more then
    match cursor with
    | none => .invalid
    | some c => if c = "" then .invalid else .more c
  else .done

theorem cursor_nonempty_iff (more : Bool) (cursor : Option String) (c : String) :
    pageStep more cursor = .more c ↔ more = true ∧ cursor = some c ∧ c ≠ "" := by
  cases more <;> cases cursor <;> simp [pageStep]
  split <;> simp_all
  intro h
  subst c
  assumption

theorem continuation_requires_cursor (cursor : Option String) :
    pageStep true cursor = .invalid ↔ cursor = none ∨ cursor = some "" := by
  cases cursor <;> simp [pageStep]

end CodeStorageFormal
