/-
  `readAtMost` and the `readPackets` byte budget (`src/internal/bounded.ts`): every buffered read is
  a prefix of the stream, never longer than its cap, and independent of how the network cut it.
-/

namespace CodeStorageFormal

/-! ## 8. Bounded Reads -/

/-- Exact model of the fold in `readAtMost` (`src/internal/bounded.ts`): `acc` is what has been kept;
    the result is the bytes and the `truncated` flag. Pulling stops at the first chunk that passes
    the cap, so later chunks are never looked at. -/
def readAtMost {α : Type} (max : Nat) : List (List α) → List α → List α × Bool
  | [], acc => (acc, false)
  | c :: cs, acc =>
    if max < acc.length + c.length then (acc ++ c.take (max - acc.length), true)
    else readAtMost max cs (acc ++ c)

theorem take_all {α : Type} : ∀ (a : List α) (n : Nat), a.length ≤ n → a.take n = a
  | [], _, _ => by simp
  | _ :: _, 0, h => by simp at h
  | x :: a, n + 1, h => by
    have h' : a.length ≤ n := by
      simp only [List.length_cons] at h
      omega
    simp [take_all a n h']

theorem take_append_le {α : Type} : ∀ (a b : List α) (n : Nat), a.length ≤ n →
    (a ++ b).take n = a ++ b.take (n - a.length)
  | [], b, n, _ => by simp
  | _ :: _, _, 0, h => by simp at h
  | x :: a, b, n + 1, h => by
    have h' : a.length ≤ n := by
      simp only [List.length_cons] at h
      omega
    simp [take_append_le a b n h']

theorem take_append_short {α : Type} : ∀ (c d : List α) (k : Nat), k < c.length →
    (c ++ d).take k = c.take k
  | [], _, _, h => by simp at h
  | _ :: _, _, 0, _ => by simp
  | x :: c, d, k + 1, h => by
    have h' : k < c.length := by
      simp only [List.length_cons] at h
      omega
    simp [take_append_short c d k h']

/-- Functional correctness: what `readAtMost` keeps is exactly the first `max` bytes of the stream. -/
theorem readAtMost_bytes {α : Type} (max : Nat) : ∀ (cs : List (List α)) (acc : List α),
    acc.length ≤ max → (readAtMost max cs acc).1 = (acc ++ cs.flatten).take max
  | [], acc, h => by
    show acc = (acc ++ ([] : List (List α)).flatten).take max
    rw [List.flatten_nil, List.append_nil, take_all acc max h]
  | c :: cs, acc, h => by
    unfold readAtMost
    split
    · rename_i hgt
      show acc ++ c.take (max - acc.length) = (acc ++ (c :: cs).flatten).take max
      rw [List.flatten_cons, take_append_le acc _ max h,
        take_append_short c cs.flatten (max - acc.length) (by omega)]
    · rename_i hle
      rw [readAtMost_bytes max cs (acc ++ c) (by rw [List.length_append]; omega),
        List.flatten_cons, List.append_assoc]

/-- `truncated` is set exactly when the stream is longer than the cap. -/
theorem readAtMost_truncated {α : Type} (max : Nat) : ∀ (cs : List (List α)) (acc : List α),
    acc.length ≤ max → ((readAtMost max cs acc).2 = true ↔ max < (acc ++ cs.flatten).length)
  | [], acc, h => by
    show (false = true ↔ max < (acc ++ ([] : List (List α)).flatten).length)
    rw [List.flatten_nil, List.append_nil]
    constructor
    · intro hf; cases hf
    · intro hlt; omega
  | c :: cs, acc, h => by
    unfold readAtMost
    split
    · rename_i hgt
      show (true = true ↔ max < (acc ++ (c :: cs).flatten).length)
      rw [List.flatten_cons, List.length_append, List.length_append]
      constructor
      · intro _; omega
      · intro _; rfl
    · rename_i hle
      rw [readAtMost_truncated max cs (acc ++ c) (by rw [List.length_append]; omega),
        List.flatten_cons, List.append_assoc]

/-- The cap holds: no buffered read is longer than `maxBytes`, whatever the stream sends. -/
theorem readAtMost_length_le {α : Type} (max : Nat) (cs : List (List α)) :
    (readAtMost max cs []).1.length ≤ max := by
  rw [readAtMost_bytes max cs [] (Nat.zero_le _), List.length_take]
  exact Nat.min_le_left _ _

/-- After retaining any prefix within the cap, repartitioning the remaining bytes preserves
    both the resulting bytes and the truncation flag. -/
theorem readAtMost_chunking_invariant_with_acc {α : Type} (max : Nat) (cs ds : List (List α))
    (acc : List α) (hacc : acc.length ≤ max) (h : cs.flatten = ds.flatten) :
    readAtMost max cs acc = readAtMost max ds acc := by
  apply Prod.ext
  · rw [readAtMost_bytes max cs acc hacc, readAtMost_bytes max ds acc hacc, h]
  · rw [Bool.eq_iff_iff, readAtMost_truncated max cs acc hacc,
      readAtMost_truncated max ds acc hacc, h]

/-- Chunk-split invariance: two streams carrying the same bytes read identically, however the
    network cut them. -/
theorem readAtMost_chunking_invariant {α : Type} (max : Nat) (cs ds : List (List α))
    (h : cs.flatten = ds.flatten) : readAtMost max cs [] = readAtMost max ds [] := by
  exact readAtMost_chunking_invariant_with_acc max cs ds [] (Nat.zero_le _) h

/-- A read that is not truncated is the whole body, and the body fits the cap: `readFile` succeeds
    only then, whatever `Content-Length` claimed. -/
theorem readAtMost_complete {α : Type} (max : Nat) (cs : List (List α))
    (h : (readAtMost max cs []).2 = false) :
    (readAtMost max cs []).1 = cs.flatten ∧ cs.flatten.length ≤ max := by
  have hnot : ¬ max < ([] ++ cs.flatten).length := by
    intro hlt
    have := (readAtMost_truncated max cs [] (Nat.zero_le _)).mpr hlt
    rw [h] at this
    cases this
  rw [List.nil_append] at hnot
  have hle : cs.flatten.length ≤ max := by omega
  refine ⟨?_, hle⟩
  rw [readAtMost_bytes max cs [] (Nat.zero_le _), List.nil_append, take_all _ _ hle]

/-- A file is rejected early only when the declared length measures the same bytes
    as the body. For a coded response the bounded stream decides on its own. -/
def acceptsFile {α : Type} (identity : Bool) (declared : Option Nat)
    (max : Nat) (cs : List (List α)) : Prop :=
  (identity = true → ∀ n, declared = some n → n ≤ max) ∧ (readAtMost max cs []).2 = false

theorem encoded_file_acceptance {α : Type} (declared : Option Nat)
    (max : Nat) (cs : List (List α)) :
    acceptsFile false declared max cs ↔ cs.flatten.length ≤ max := by
  constructor
  · intro h
    exact (readAtMost_complete max cs h.2).2
  · intro h
    refine ⟨by simp, ?_⟩
    cases heq : (readAtMost max cs []).2 with
    | false => rfl
    | true =>
      have hgt := (readAtMost_truncated max cs [] (Nat.zero_le _)).mp heq
      rw [List.nil_append] at hgt
      omega

theorem accepted_file_is_whole {α : Type} {identity : Bool} {declared : Option Nat}
    {max : Nat} {cs : List (List α)} (h : acceptsFile identity declared max cs) :
    (readAtMost max cs []).1 = cs.flatten :=
  (readAtMost_complete max cs h.2).1

/-- One chunk through `readPackets`' budget (`src/internal/bounded.ts`): the bytes kept and whether
    the chunk passed the cap. -/
def budgetKept (max read chunk : Nat) : Nat :=
  if max - read < chunk then max - read else chunk

/-- The budget invariant: `read` never passes `maxBytes`, a kept slice is never longer than its
    chunk, and a truncated chunk lands exactly on the cap. -/
theorem budgetKept_invariant (max read chunk : Nat) (h : read ≤ max) :
    budgetKept max read chunk ≤ chunk ∧ read + budgetKept max read chunk ≤ max ∧
      (max - read < chunk → read + budgetKept max read chunk = max) := by
  unfold budgetKept
  split <;> omega

/-- Non-vacuity: a 5-byte stream in chunks of 2, 2, 1 under a 3-byte cap is cut to 3 and truncated. -/
theorem readAtMost_witness :
    readAtMost 3 [[1, 2], [3, 4], [5]] ([] : List Nat) = ([1, 2, 3], true) := by decide

/-- Non-vacuity: the same stream under a 5-byte cap is whole and not truncated. -/
theorem readAtMost_witness_whole :
    readAtMost 5 [[1, 2], [3, 4], [5]] ([] : List Nat) = ([1, 2, 3, 4, 5], false) := by decide

/-- Without a length header, the decoded byte count alone decides admission. -/
theorem file_without_length {α : Type} (identity : Bool) (cap : Nat) (cs : List (List α)) :
    acceptsFile identity none cap cs ↔ cs.flatten.length ≤ cap := by
  rw [← encoded_file_acceptance (none : Option Nat)]
  simp [acceptsFile]

/-- Identity transfers must fit both the advertised budget and the observed budget. -/
theorem identity_file_acceptance {α : Type} (declared cap : Nat) (cs : List (List α)) :
    acceptsFile true (some declared) cap cs ↔ declared ≤ cap ∧ cs.flatten.length ≤ cap := by
  rw [← encoded_file_acceptance (some declared)]
  simp [acceptsFile]

/-- Raising the caller's limit never rejects a previously admitted file. -/
theorem file_acceptance_mono {α : Type} {identity : Bool} {declared : Option Nat}
    {small large : Nat} {cs : List (List α)} (hle : small ≤ large)
    (ok : acceptsFile identity declared small cs) : acceptsFile identity declared large cs := by
  refine ⟨fun hi n hn => Nat.le_trans (ok.1 hi n hn) hle, ?_⟩
  have fits := Nat.le_trans (readAtMost_complete small cs ok.2).2 hle
  exact ((encoded_file_acceptance declared large cs).mpr fits).2

/-- Refusing an oversized decoded body cannot be avoided by omitting its header. -/
theorem file_over_limit_rejected {α : Type} {cap : Nat} {cs : List (List α)}
    (h : cap < cs.flatten.length) (identity : Bool) (declared : Option Nat) :
    ¬ acceptsFile identity declared cap cs := by
  intro ok
  exact Nat.not_le_of_lt h (readAtMost_complete cap cs ok.2).2

/-- A smaller preview is the prefix of any larger bounded read. -/
theorem readAtMost_nested_prefix {α : Type} {small large : Nat} (h : small ≤ large)
    (cs : List (List α)) :
    (readAtMost large cs []).1.take small = (readAtMost small cs []).1 := by
  rw [readAtMost_bytes large cs [] (Nat.zero_le _), readAtMost_bytes small cs [] (Nat.zero_le _),
    List.take_take]
  congr 1 <;> omega

/-- Splitting a packet fragment changes neither its consumed budget nor the next cursor. -/
theorem budgetKept_split (cap pos a b : Nat) :
    budgetKept cap pos (a + b) =
      budgetKept cap pos a + budgetKept cap (pos + budgetKept cap pos a) b := by
  by_cases h : cap - pos < a
  · have hsum : cap - pos < a + b := by omega
    simp only [budgetKept, ite_eq_left h, ite_eq_left hsum]
    split <;> omega
  · simp only [budgetKept, ite_eq_right h]
    split <;> split <;> omega

end CodeStorageFormal
