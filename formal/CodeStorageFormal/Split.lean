/-
  Sublist matching and the slash-splitting algebra matching JS `String.prototype.split("/")`.
-/
import CodeStorageFormal.Utf16

namespace CodeStorageFormal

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
    · rw [ite_eq_left hp]
      obtain ⟨suf, hsuf⟩ := (hasPrefix_eq_true_iff p []).mp hp
      exact ⟨fun _ => ⟨[], suf, by simpa using hsuf⟩, fun _ => rfl⟩
    · rw [ite_eq_right hp]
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
    · rw [ite_eq_left hp]
      obtain ⟨suf, hsuf⟩ := (hasPrefix_eq_true_iff p (x :: xs)).mp hp
      exact ⟨fun _ => ⟨[], suf, by simpa using hsuf⟩, fun _ => rfl⟩
    · rw [ite_eq_right hp]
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

end CodeStorageFormal
