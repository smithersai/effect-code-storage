; credentialed_status_gate_partition (sensitivity)
;
; CodeStorage's `send` and GitProxy.uploadPack run every credentialed request with redirect
; following off, refuse an answer isRedirect names (any 3xx, or the status 0 a browser gives
; an opaque redirect), and `send` fails on any other status over 299.
; Claim: redirect, failure and success partition the statuses; a body is decoded as a success
; only for 1..299; and no status the proxy passes to the guest is a redirect.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/redirects.ts::isRedirect
;   src/CodeStorage.ts::send
;   src/GitProxy.ts::uploadPack
;
; Broken on purpose: isRedirect forgets the opaque status 0, so a redirect counts as a success.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const s Int)
(define-fun redirect () Bool (and (>= s 300) (< s 400)))
(define-fun failure () Bool (and (not redirect) (>= s 300)))
(define-fun success () Bool (and (not redirect) (not failure)))
(assert (>= s 0))
(assert (<= s 999))
(assert (not (and (or redirect failure success) (not (and redirect failure)) (not (and redirect success)) (not (and failure success)) (=> success (and (>= s 1) (<= s 299))) (=> (not redirect) (and (not (= s 0)) (or (< s 300) (>= s 400)))))))
(check-sat)
