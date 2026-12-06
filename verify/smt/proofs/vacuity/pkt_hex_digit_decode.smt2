; pkt_hex_digit_decode (vacuity)
;
; headerLength decodes one header byte as a digit: `0-9` is byte - 0x30, lowercase `a-f` is
; byte - 0x57, anything else is -1 and the header is refused. Claim: a decoded digit is in
; 0..15, exactly the lowercase hex bytes decode, and uppercase `A-F` never does.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/bounded.ts::headerLength
;
; Hypotheses only: they must be satisfiable.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const b Int)
(define-fun digit ((b Int)) Int (ite (and (>= b 48) (<= b 57)) (- b 48) (ite (and (>= b 97) (<= b 102)) (- b 87) (- 1))))
(assert (>= b 0))
(assert (<= b 255))
(check-sat)
