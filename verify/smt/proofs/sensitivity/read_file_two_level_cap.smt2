; read_file_two_level_cap (sensitivity)
;
; readFile refuses a file whose Content-Length passes maxBytes before reading it, then reads
; the body through readAtMost and refuses it when truncated. readAtMost keeps
; min(actual, maxBytes) bytes and reports truncation exactly when actual > maxBytes
; (proved in formal/CodeStorageFormal/Bounded.lean). `declared` is whatever the server
; claimed, or absent; nothing ties it to `actual`.
; Claim: a successful read returns the whole body and it fits maxBytes, even when
; Content-Length is missing or lies.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/CodeStorage.ts::readFile
;   src/internal/bounded.ts::readAtMost
;   src/internal/bounded.ts::isReadLimit
;
; Broken on purpose: the truncation check is dropped, so a lying Content-Length returns a cut file.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const max Int)
(declare-const declared Int)
(declare-const hasDeclared Bool)
(declare-const actual Int)
(define-fun refusedEarly () Bool (and hasDeclared (> declared max)))
(define-fun kept () Int (ite (> actual max) max actual))
(define-fun truncated () Bool (> actual max))
(define-fun success () Bool (not refusedEarly))
(assert (>= max 0))
(assert (<= max 9007199254740991))
(assert (>= actual 0))
(assert (not (=> success (and (= kept actual) (<= kept max)))))
(check-sat)
