; read_packets_budget_invariant (vacuity)
;
; readPackets keeps `chunk.subarray(0, room)` with room = maxBytes - read when a chunk passes
; the cap, else the whole chunk. Claim (inductive step): the kept slice is within the chunk,
; `read` never passes maxBytes, a truncated chunk lands exactly on the cap, and an
; untruncated chunk is kept whole.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/bounded.ts::readPackets
;   src/internal/bounded.ts::isReadLimit
;
; Hypotheses only: they must be satisfiable.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const max Int)
(declare-const read Int)
(declare-const c Int)
(define-fun room () Int (- max read))
(define-fun truncated () Bool (> c room))
(define-fun kept () Int (ite truncated room c))
(define-fun read2 () Int (+ read kept))
(assert (>= read 0))
(assert (<= read max))
(assert (>= c 0))
(assert (<= max 9007199254740991))
(check-sat)
