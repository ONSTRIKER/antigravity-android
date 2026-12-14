"""
enterprise_auth.py - Patches authclient personal/enterprise validator eligibility gate:
ldrb wR,[xB,#8] ; tbz wR,#0,fail  ->  movz wR,#1 ; strb wR,[xB,#8]
Register-generic across upstream builds (e.g. x0/w3 in 2.35.2, x3/w4 in 2.40.0).
"""
import struct
from typing import Tuple, Dict, Any, List, Union

EXPECTED_COUNT = 1

def _encode_patch(base_reg: int, val_reg: int) -> bytes:
    movz_w_1 = 0x52800020 | (val_reg & 31)
    strb_w_8 = 0x39002000 | ((base_reg & 31) << 5) | (val_reg & 31)
    return struct.pack("<II", movz_w_1, strb_w_8)

def scan(data: Union[bytes, bytearray, memoryview]) -> Tuple[List[Tuple[int, int, int]], List[Tuple[int, int, int]]]:
    raw: List[Tuple[int, int, int]] = []
    pat: List[Tuple[int, int, int]] = []
    buf = bytes(data) if not isinstance(data, (bytes, bytearray)) else data
    mv = memoryview(buf)
    n = len(buf)

    # Raw site:
    #   w0: ldrb wR, [xB, #8]             -> (w0 & 0xfffffc00) == 0x39402000
    #   w1: tbz  wR, #0, rel              -> (w1 & 0xfff8001f) == (0x36000000 | R)
    #   w2 or w3: stp xT1, xT2, [xB, #96] -> (w & 0xffff83e0) == (0xa9060000 | (B << 5))
    pos = 0
    while True:
        pos = buf.find(b"\x40\x39", pos)
        if pos == -1:
            break
        off = pos - 2
        if off >= 0 and (off & 3) == 0 and off + 16 <= n:
            w0, w1, w2, w3 = struct.unpack_from("<4I", mv, off)
            if (w0 & 0xfffffc00) == 0x39402000:
                val_reg = w0 & 31
                base_reg = (w0 >> 5) & 31
                if (w1 & 0xfff8001f) == (0x36000000 | val_reg):
                    want_stp = 0xa9060000 | (base_reg << 5)
                    if (w2 & 0xffff83e0) == want_stp or (w3 & 0xffff83e0) == want_stp:
                        raw.append((off, base_reg, val_reg))
        pos += 2

    # Patched site:
    #   w0: movz wR, #1                   -> (w0 & 0xffffffe0) == 0x52800020
    #   w1: strb wR, [xB, #8]             -> (w1 & 0xfffffc1f) == (0x39002000 | R)
    #   w2 or w3: stp xT1, xT2, [xB, #96] -> (w & 0xffff83e0) == (0xa9060000 | (B << 5))
    pos = 0
    while True:
        pos = buf.find(b"\x80\x52", pos)
        if pos == -1:
            break
        off = pos - 2
        if off >= 0 and (off & 3) == 0 and off + 16 <= n:
            w0, w1, w2, w3 = struct.unpack_from("<4I", mv, off)
            if (w0 & 0xffffffe0) == 0x52800020:
                val_reg = w0 & 31
                if (w1 & 0xfffffc1f) == (0x39002000 | val_reg):
                    base_reg = (w1 >> 5) & 31
                    want_stp = 0xa9060000 | (base_reg << 5)
                    if (w2 & 0xffff83e0) == want_stp or (w3 & 0xffff83e0) == want_stp:
                        pat.append((off, base_reg, val_reg))
        pos += 2

    return raw, pat

def apply(data: bytearray, verify: bool = False, dry_run: bool = False, allow_missing: bool = False) -> Tuple[bool, Dict[str, Any]]:
    raw, pat = scan(data)
    total = len(raw) + len(pat)

    info = {
        "name": "enterprise_auth_gate",
        "expected": EXPECTED_COUNT,
        "raw_count": len(raw),
        "patched_count": len(pat),
        "raw_offsets": [hex(x[0]) for x in raw],
        "patched_offsets": [hex(x[0]) for x in pat]
    }

    if total == 0:
        if allow_missing:
            info["status"] = "skipped_missing"
            return True, info
        info["status"] = "missing_signature"
        return False, info

    if total != EXPECTED_COUNT:
        info["status"] = f"unexpected_count_{total}"
        return False, info

    if verify:
        ok = (len(raw) == 0 and len(pat) == EXPECTED_COUNT)
        info["status"] = "verified" if ok else "unverified"
        return ok, info

    if len(raw) == 0:
        info["status"] = "already_patched"
        return True, info

    if not dry_run:
        for off, base_reg, val_reg in raw:
            repl = _encode_patch(base_reg, val_reg)
            data[off:off + len(repl)] = repl
        info["status"] = "patched"
    else:
        info["status"] = "dry_run"

    return True, info
