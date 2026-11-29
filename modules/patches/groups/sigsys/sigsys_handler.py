"""
sigsys_handler.py - Preserves LD_PRELOAD SIGSYS (31) handler for libseccomp_compat.so
by making x86_64 Go runtime.rt_sigaction return 0 when sig == 31.
"""
import os
import sys
from typing import Any, Dict, Tuple

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PATCHES_ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))
ENGINE_DIR = os.path.join(PATCHES_ROOT, "engine")
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

import byte_replacer

TARGET = bytes.fromhex(
    "cccccccccccccc488b7c2408488b742410488b5424184c8b542420b80d0000000f0589442428c3"
)
REPLACEMENT = bytes.fromhex(
    "31c089442428c34889e08b780883ff1f74ee488b7010488b50184c8b5020b80d0000000f05ebdb"
)
EXPECTED_COUNT = 1


def apply(
    data: bytearray,
    verify: bool = False,
    dry_run: bool = False,
    allow_missing: bool = False,
) -> Tuple[bool, Dict[str, Any]]:
    raw_offsets = byte_replacer.find_offsets(data, TARGET)
    pat_offsets = byte_replacer.find_offsets(data, REPLACEMENT)

    total = len(raw_offsets) + len(pat_offsets)
    info: Dict[str, Any] = {
        "name": "sigsys",
        "expected": EXPECTED_COUNT,
        "raw_count": len(raw_offsets),
        "patched_count": len(pat_offsets),
        "raw_offsets": [hex(x) for x in raw_offsets],
        "patched_offsets": [hex(x) for x in pat_offsets],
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
        ok = len(raw_offsets) == 0 and len(pat_offsets) == EXPECTED_COUNT
        info["status"] = "verified" if ok else "unverified"
        return ok, info

    if len(raw_offsets) == 0:
        info["status"] = "already_patched"
        return True, info

    if not dry_run:
        for off in raw_offsets:
            data[off:off + len(REPLACEMENT)] = REPLACEMENT
        info["status"] = "patched"
    else:
        info["status"] = "dry_run"

    return True, info
