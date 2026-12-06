; read_packets_linear_copy_potential (sensitivity)
;
; Linear growth of readPackets: `deliver` joins the held chunks (one copy of `size` bytes)
; only once a whole header (4 bytes) or a whole packet has arrived. Before a join it holds r
; bytes left from the last join plus a >= 1 bytes arrived since; after it, r2 bytes remain.
; Potential: a held byte is owed 1 more copy when its packet's length is known, 2 when not.
; Claim (amortized step): copied + phi' <= 3 * arrived + phi. Summed over a read, with
; phi = 0 at the start, total bytes copied <= 3 * total bytes read, however the network cuts
; the stream: no quadratic re-joining.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/bounded.ts::readPackets
;
; Broken on purpose: the bound is 2 copies per byte instead of 3, which a header split across chunks breaks.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const r Int)
(declare-const a Int)
(declare-const known Bool)
(declare-const len Int)
(declare-const h Int)
(declare-const r2 Int)
(declare-const known2 Bool)
(define-fun first () Int (ite (= h 0) 4 h))
(define-fun copied () Int (+ r a))
(define-fun phi () Int (ite known r (* 2 r)))
(define-fun phi2 () Int (ite known2 r2 (* 2 r2)))
(assert (>= r 0))
(assert (>= a 1))
(assert (>= r2 0))
(assert (=> known (and (>= len 4) (< r len))))
(assert (=> (not known) (< r 4)))
(assert (>= (+ r a) (ite known len 4)))
(assert (=> known (<= r2 (- (+ r a) len))))
(assert (=> (not known) (or (= h 0) (and (>= h 4) (<= h 65535)))))
(assert (=> (and (not known) (>= (+ r a) first)) (<= r2 (- (+ r a) first))))
(assert (=> (and (not known) (< (+ r a) first)) (and (= r2 (+ r a)) known2)))
(assert (not (<= (+ copied phi2) (+ (* 2 a) phi))))
(check-sat)
