; pkt_header_roundtrip_bv (vacuity)
;
; packet (scopedGit) and pkt (GitRemote) write a length as `(n).toString(16).padStart(4, "0")`;
; headerLength reads four bytes back. Claim, over every 16-bit length: all four written bytes
; decode, and the decoded length is the written one. Bit-precise, no bound on n.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/bounded.ts::headerLength
;   src/internal/scopedGit.ts::packet
;   src/GitRemote.ts::pkt
;
; Hypotheses only: they must be satisfiable.
;
; Expected: sat
(set-logic QF_BV)
(declare-const n (_ BitVec 16))
(define-fun hexchar ((d (_ BitVec 8))) (_ BitVec 8) (ite (bvult d #x0a) (bvadd d #x30) (bvadd d #x57)))
(define-fun digit ((b (_ BitVec 8))) (_ BitVec 8) (ite (and (bvuge b #x30) (bvule b #x39)) (bvsub b #x30) (ite (and (bvuge b #x61) (bvule b #x66)) (bvsub b #x57) #xff)))
(define-fun nib3 () (_ BitVec 8) (concat #x0 ((_ extract 15 12) n)))
(define-fun nib2 () (_ BitVec 8) (concat #x0 ((_ extract 11 8) n)))
(define-fun nib1 () (_ BitVec 8) (concat #x0 ((_ extract 7 4) n)))
(define-fun nib0 () (_ BitVec 8) (concat #x0 ((_ extract 3 0) n)))
(define-fun g3 () (_ BitVec 8) (digit (hexchar nib3)))
(define-fun g2 () (_ BitVec 8) (digit (hexchar nib2)))
(define-fun g1 () (_ BitVec 8) (digit (hexchar nib1)))
(define-fun g0 () (_ BitVec 8) (digit (hexchar nib0)))
(check-sat)
