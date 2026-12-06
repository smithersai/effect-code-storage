/-
  `scopedGit.negotiation` (`src/internal/scopedGit.ts`): packet-level state machine safety (have stripping, tip-only wants).
-/

namespace CodeStorageFormal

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

end CodeStorageFormal
