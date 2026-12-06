; pkt_header_length_range_injective (sensitivity)
;
; headerLength folds four digits as length = length * 16 + digit. Claim: the result is in
; 0..65535, and two headers with the same length have the same four digits, so a length has
; one spelling and a reader and a writer can never disagree about where a packet ends.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/bounded.ts::headerLength
;
; Broken on purpose: a digit may be 16 (the decode bound is off by one), so two spellings collide.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const d0 Int)
(declare-const d1 Int)
(declare-const d2 Int)
(declare-const d3 Int)
(declare-const e0 Int)
(declare-const e1 Int)
(declare-const e2 Int)
(declare-const e3 Int)
(assert (and (>= d0 0) (<= d0 16)))
(assert (and (>= d1 0) (<= d1 16)))
(assert (and (>= d2 0) (<= d2 16)))
(assert (and (>= d3 0) (<= d3 16)))
(assert (and (>= e0 0) (<= e0 16)))
(assert (and (>= e1 0) (<= e1 16)))
(assert (and (>= e2 0) (<= e2 16)))
(assert (and (>= e3 0) (<= e3 16)))
(assert (not (and (>= (+ (* 16 (+ (* 16 (+ (* 16 d0) d1)) d2)) d3) 0) (<= (+ (* 16 (+ (* 16 (+ (* 16 d0) d1)) d2)) d3) 65535) (=> (= (+ (* 16 (+ (* 16 (+ (* 16 d0) d1)) d2)) d3) (+ (* 16 (+ (* 16 (+ (* 16 e0) e1)) e2)) e3)) (and (= d0 e0) (= d1 e1) (= d2 e2) (= d3 e3))))))
(check-sat)
