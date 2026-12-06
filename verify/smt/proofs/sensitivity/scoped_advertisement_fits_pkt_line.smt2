; scoped_advertisement_fits_pkt_line (sensitivity)
;
; scopedGit.packet writes a length with no cap of its own: over 65,535 it would take a fifth
; hex digit and corrupt the framing. GitProxy.uploadPack frames two lines that hold the
; branch: `<tip> HEAD\0side-band-64k ofs-delta symref=HEAD:refs/heads/<branch>\n` and
; `<tip> refs/heads/<branch>\n`. validBranch admits at most 255 UTF-16 units, and well-formed
; UTF-16 encodes to at most 3 UTF-8 bytes per unit; a tip is 40 or 64 hex digits.
; Claim: both framed lines fit four hex digits with room to spare, and the whole synthetic
; advertisement is under 2 KiB.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/GitProxy.ts::uploadPack
;   src/internal/scopedGit.ts::validBranch
;   src/internal/scopedGit.ts::packet
;
; Broken on purpose: validBranch's 255-unit cap is dropped, so a long branch overflows the header.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const units Int)
(declare-const bytes Int)
(declare-const tip Int)
(define-fun headline () Int (+ 4 tip 54 bytes))
(define-fun refline () Int (+ 4 tip 13 bytes))
(define-fun advertisement () Int (+ 4 26 4 headline refline 4))
(assert (>= units 1))
(assert (>= bytes units))
(assert (<= bytes (* 3 units)))
(assert (or (= tip 40) (= tip 64)))
(assert (not (and (<= headline 65535) (<= refline 65535) (<= advertisement 2048))))
(check-sat)
