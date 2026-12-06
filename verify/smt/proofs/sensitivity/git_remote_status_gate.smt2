; git_remote_status_gate (sensitivity)
;
; GitRemote.head and GitRemote.ref answer 401/403/404 with `not_found`, a redirect the
; transport did not follow (isRedirect: any 3xx or the opaque status 0) or any other status
; over 299 with `unavailable`, and only then look at the content type and read pkt-lines.
; Claim: the pkt-line reader runs only for statuses 1..299. The sensitivity variant is the
; gate as it was before this suite (`status >= 300` alone): an opaque redirect to a
; credentialed request reached the reader and was reported as `invalid_response`.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/GitRemote.ts::head
;   src/GitRemote.ts::ref
;   src/internal/redirects.ts::isRedirect
;
; Broken on purpose: the gate is `status >= 300` alone, the code before the fix: status 0 is read.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const s Int)
(define-fun notfound () Bool (or (= s 401) (= s 403) (= s 404)))
(define-fun unavailable () Bool (and (not notfound) (>= s 300)))
(define-fun reads () Bool (and (not notfound) (not unavailable)))
(assert (>= s 0))
(assert (<= s 999))
(assert (not (=> reads (and (>= s 1) (<= s 299)))))
(check-sat)
