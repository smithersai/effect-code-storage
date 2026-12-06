; ls_refs_pkt_cap_fits_four_hex_digits (sensitivity)
;
; GitRemote.pkt refuses a line over maxPktBytes - 4 = 65,516, first by UTF-16 units (before
; encoding it) and then by UTF-8 bytes. A string's UTF-8 form has at least as many bytes as
; it has UTF-16 units.
; Claim: an accepted line frames to at most 65,520 bytes, which four hex digits can say, and
; the early refusal by units never refuses a line the byte check would accept.
;
; Modeled source (hashed in verify/smt/model_pins.json):
;   src/GitRemote.ts::pkt
;   src/GitRemote.ts::maxPktBytes
;
; Broken on purpose: only the UTF-16 unit check runs, so a multi-byte line passes the cap.
;
; Expected: sat
(set-logic QF_LIA)
(declare-const units Int)
(declare-const bytes Int)
(define-fun early () Bool (> units (- 65520 4)))
(define-fun late () Bool false)
(define-fun accepted () Bool (and (not early) (not late)))
(define-fun framed () Int (+ bytes 4))
(assert (>= units 0))
(assert (>= bytes units))
(assert (<= bytes (* 3 units)))
(assert (not (=> accepted (and (>= framed 4) (<= framed 65520) (<= framed 65535)))))
(check-sat)
