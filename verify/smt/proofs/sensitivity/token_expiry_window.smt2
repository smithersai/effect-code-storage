; token_expiry_window (sensitivity)
;
; Every token `send` and `gitRemote` sign has iat = floor(now / 1000) and
; exp = iat + tokenTtlSeconds (300), written by token.sign.
; Claim: a token lives exactly 300 seconds, under the 3,600 Code Storage allows; it is never
; issued in the future; and it expires within the last second of the five minutes after the
; request's clock reading, never later.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/CodeStorage.ts::tokenTtlSeconds
;   src/CodeStorage.ts::send
;   src/CodeStorage.ts::gitRemote
;   src/internal/token.ts::sign
;
; Broken on purpose: iat is rounded up instead of down, so a token is issued in the future.
;
; Expected: sat
(set-logic QF_NIA)
(declare-const now Int)
(define-fun iat () Int (div (+ now 999) 1000))
(define-fun exp () Int (+ iat 300))
(assert (>= now 0))
(assert (not (and (= (- exp iat) 300) (<= (- exp iat) 3600) (<= (* iat 1000) now) (<= (* exp 1000) (+ now 300000)) (> (* exp 1000) (+ now 299000)))))
(check-sat)
