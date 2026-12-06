; problem_code_regex_bounded (sensitivity)
;
; problemCode lets a provider's `code` into an error only when it matches
; /^[a-z][a-z0-9_]{0,63}$/: one lowercase letter, then `tail` characters (0 to 63) from
; [a-z0-9_]. `c` is any character of an accepted code.
; Claim: an accepted code has 1 to 64 characters, and none is a space, newline, quote, slash,
; backslash, NUL or any other character outside `0`..`z`: it is an identifier, never free
; text.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/CodeStorage.ts::problemCode
;
; Broken on purpose: the tail class admits a space, so free text passes.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const first Int)
(declare-const tail Int)
(declare-const c Int)
(define-fun lower ((x Int)) Bool (and (>= x 97) (<= x 122)))
(define-fun tailclass ((x Int)) Bool (or (lower x) (and (>= x 48) (<= x 57)) (= x 95) (= x 32)))
(define-fun len () Int (+ 1 tail))
(assert (lower first))
(assert (>= tail 0))
(assert (<= tail 63))
(assert (or (= c first) (and (>= tail 1) (tailclass c))))
(assert (not (and (>= len 1) (<= len 64) (>= c 48) (<= c 122) (not (= c 32)) (not (= c 10)) (not (= c 34)) (not (= c 47)) (not (= c 92)) (not (= c 0)))))
(check-sat)
