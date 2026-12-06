; negotiation_cursor_in_bounds_and_progress (sensitivity)
;
; One turn of the loop in negotiation over a body GitProxy.uploadPack capped at 1 MiB. The
; header regex matched four bytes at `offset`; `size` is its value. A size of 1 to 4, or one
; that passes the buffer, returns undefined.
; Claim: the cursor moves forward by at least 4 and never passes the buffer (so the loop ends
; within len / 4 turns and every byte is validated once), and a data packet's payload
; [offset + 4, offset + size) is non-empty and inside the buffer.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/scopedGit.ts::negotiation
;   src/GitProxy.ts::uploadPack
;
; Broken on purpose: a size of 1 to 4 is no longer refused, so the cursor can stall or step backwards.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const len Int)
(declare-const offset Int)
(declare-const size Int)
(define-fun offset2 () Int (ite (= size 0) (+ offset 4) (+ (+ offset 4) (- size 4))))
(assert (>= offset 0))
(assert (<= (+ offset 4) len))
(assert (<= len 1048576))
(assert (and (>= size 0) (<= size 65535)))
(assert (not (> (+ offset size) len)))
(assert (not (and (>= (- offset2 offset) 4) (<= offset2 len) (=> (> size 0) (and (>= (- size 4) 1) (<= (+ offset size) len) (= offset2 (+ offset size)))))))
(check-sat)
