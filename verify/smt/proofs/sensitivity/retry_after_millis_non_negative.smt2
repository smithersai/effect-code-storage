; retry_after_millis_non_negative (sensitivity)
;
; retryAfterMillis turns `Retry-After` into milliseconds from now: digits (so a non-negative
; count of seconds) times 1000 if safe, or a parsed HTTP date minus the clock, floored at 0.
; Claim: given a valid input, the returned delay is safe and nonnegative. The policy never gets a
; negative time, even for a date in the past.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/CodeStorage.ts::retryAfterMillis
;
; Broken on purpose: the `Math.max(0, ...)` floor is dropped, so a date in the past is a negative delay.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const isDelta Bool)
(declare-const seconds Int)
(declare-const at Int)
(declare-const now Int)
(define-fun result () Int (ite isDelta (* seconds 1000) (- at now)))
(assert (>= seconds 0))
(assert (=> isDelta (<= (* seconds 1000) 9007199254740991)))
(assert (>= now 0))
(assert (<= at 8640000000000000))
(assert (not (and (>= result 0) (<= result 9007199254740991))))
(check-sat)
