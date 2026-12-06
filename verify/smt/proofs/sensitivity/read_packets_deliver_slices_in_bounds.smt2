; read_packets_deliver_slices_in_bounds (sensitivity)
;
; One turn of the loop in readPackets' `deliver`. `known` says a header has been read and
; `len` is its packet's whole length; `h` is the header read this turn. The loop runs while
; size - offset >= (length ?? 4), and returns invalid for a header of 1 to 3.
; Claim: the header slice [offset, offset + 4) and the payload slice [offset + 4, offset + len)
; are inside the buffer and not inverted, the offset never passes the buffer, and every turn
; makes progress (the offset grows, or an unknown length becomes known), so the loop ends.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/bounded.ts::readPackets
;
; Broken on purpose: a header of 1 to 3 is no longer refused, so a payload slice can be inverted.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const size Int)
(declare-const offset Int)
(declare-const known Bool)
(declare-const len Int)
(declare-const h Int)
(define-fun offset2 () Int (ite known (+ offset len) (ite (= h 0) (+ offset 4) offset)))
(define-fun known2 () Bool (and (not known) (not (= h 0))))
(assert (>= offset 0))
(assert (<= offset size))
(assert (=> known (and (>= len 4) (<= len 65535))))
(assert (>= (- size offset) (ite known len 4)))
(assert (and (>= h 0) (<= h 65535)))
(assert (not (and (=> (not known) (<= (+ offset 4) size)) (=> (and (not known) (not (= h 0))) (>= h 4)) (=> known (and (<= (+ offset 4) (+ offset len)) (<= (+ offset len) size))) (<= offset2 size) (or (> offset2 offset) (and (not known) known2)))))
(check-sat)
