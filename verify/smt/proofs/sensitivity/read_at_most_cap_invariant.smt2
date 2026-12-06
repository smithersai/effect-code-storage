; read_at_most_cap_invariant (sensitivity)
;
; readAtMost keeps `chunk.subarray(0, maxBytes - size)` and stops when size + chunk.length
; passes the cap, else the whole chunk. isReadLimit admits only non-negative safe integers.
; Claim (inductive step): size never passes maxBytes, never shrinks, stays an exactly
; representable integer, and the cut is a strict, non-negative prefix of the chunk.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/bounded.ts::readAtMost
;   src/internal/bounded.ts::isReadLimit
;
; Broken on purpose: the invariant `size <= maxBytes` is dropped, so the cut can be negative.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const max Int)
(declare-const size Int)
(declare-const c Int)
(define-fun over () Bool (> (+ size c) max))
(define-fun take () Int (- max size))
(define-fun size2 () Int (ite over max (+ size c)))
(assert (>= max 0))
(assert (<= max 9007199254740991))
(assert (>= size 0))
(assert (>= c 0))
(assert (not (and (<= size2 max) (>= size2 size) (<= size2 9007199254740991) (=> over (and (>= take 0) (< take c))))))
(check-sat)
