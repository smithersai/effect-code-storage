; namespace_plus_separator (proof)
;
; gitRemote builds a remote path from encodeURIComponent of each `/`-separated segment, then
; appends `+ephemeral` for the ephemeral namespace, then `.git`. encodeURIComponent emits
; only ASCII letters, digits, `-_.!~*'()` and `%` escapes (ECMA-262 Encode); it writes a
; literal `+` as `%2B`.
; Claim: for every pair of encoded paths p and q, `p.git` differs from `q+ephemeral.git`:
; no repository's default remote is another repository's ephemeral remote.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/CodeStorage.ts::gitRemote
;   src/CodeStorage.ts::validRepo
;
; Expected: unsat
(set-logic QF_S)
(declare-const p String)
(declare-const q String)
(assert (str.in_re p (re.* (re.union (re.range "0" "9") (re.range "A" "Z") (re.range "a" "z") (str.to_re "-") (str.to_re "_") (str.to_re ".") (str.to_re "!") (str.to_re "~") (str.to_re "*") (str.to_re "'") (str.to_re "(") (str.to_re ")") (str.to_re "%") (str.to_re "/")))))
(assert (str.in_re q (re.* (re.union (re.range "0" "9") (re.range "A" "Z") (re.range "a" "z") (str.to_re "-") (str.to_re "_") (str.to_re ".") (str.to_re "!") (str.to_re "~") (str.to_re "*") (str.to_re "'") (str.to_re "(") (str.to_re ")") (str.to_re "%") (str.to_re "/")))))
(assert (not (not (= (str.++ p ".git") (str.++ q "+ephemeral.git")))))
(check-sat)
