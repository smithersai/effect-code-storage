; namespace_plus_separator (sensitivity)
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
; Broken on purpose: segments are joined unencoded, so a repository named `x+ephemeral` collides.
;
; Expected: sat
(set-logic QF_S)
(declare-const p String)
(declare-const q String)
(assert (str.in_re p (re.* re.allchar)))
(assert (str.in_re q (re.* re.allchar)))
(assert (not (not (= (str.++ p ".git") (str.++ q "+ephemeral.git")))))
(check-sat)
