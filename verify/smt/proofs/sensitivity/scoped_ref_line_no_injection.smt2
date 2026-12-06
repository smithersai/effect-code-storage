; scoped_ref_line_no_injection (sensitivity)
;
; GitProxy.uploadPack writes `<tip> refs/heads/<branch>\n` into the advertisement it
; synthesizes. validBranch refuses a branch holding any UTF-16 unit in
; /[\x00-\x20\x7f~^:?*[\\]/; the tip is the 40 or 64 hex digits listedRef took from the
; upstream's ls-refs answer. `c` is the unit at an arbitrary index `i` of the line.
; Claim: the line holds no NUL, its only space is the one after the tip, and its only
; newline is its last unit, so a branch name can never start a second ref line or a
; capability list.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/internal/scopedGit.ts::validBranch
;   src/GitProxy.ts::uploadPack
;   src/GitRemote.ts::listedRef
;
; Broken on purpose: the forbidden class is \x00-\x09 and \x0b-\x20: it forgets the newline.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const tip Int)
(declare-const n Int)
(declare-const i Int)
(declare-const c Int)
(define-fun infix () Int 12)
(define-fun len () Int (+ tip infix n 1))
(define-fun hexdigit ((x Int)) Bool (or (and (>= x 48) (<= x 57)) (and (>= x 97) (<= x 102))))
(define-fun infixchar ((x Int)) Bool (or (= x 47) (= x 97) (= x 100) (= x 101) (= x 102) (= x 104) (= x 114) (= x 115)))
(define-fun forbidden ((x Int)) Bool (or (and (>= x 0) (<= x 9)) (and (>= x 11) (<= x 32)) (= x 127)))
(assert (or (= tip 40) (= tip 64)))
(assert (>= n 1))
(assert (<= n 255))
(assert (>= i 0))
(assert (< i len))
(assert (>= c 0))
(assert (<= c 65535))
(assert (=> (< i tip) (hexdigit c)))
(assert (=> (= i tip) (= c 32)))
(assert (=> (and (> i tip) (< i (+ tip infix))) (infixchar c)))
(assert (=> (and (>= i (+ tip infix)) (< i (+ tip infix n))) (not (forbidden c))))
(assert (=> (= i (- len 1)) (= c 10)))
(assert (not (and (not (= c 0)) (=> (= c 32) (= i tip)) (=> (= c 10) (= i (- len 1))))))
(check-sat)
