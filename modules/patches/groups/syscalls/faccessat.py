"""
faccessat.py - Retargets Android-seccomp-trapped syscall.faccessat2:
- AArch64: MOVZ X0, #439 (0xd28036e0) -> MOVZ X0, #48 (0xd2800600).
- x86_64:  SYS_faccessat2 (439 / 0x1b7) -> SYS_faccessat (269 / 0x10d).
"""
import os
import sys
from typing import Any, Dict, Tuple

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import _syscall_common

FACCESSAT2_IMM = 439
FACCESSAT_IMM = 48
X86_64_FACCESSAT2_NR = 439
X86_64_FACCESSAT_NR = 269
FUNC_NAME = "syscall.faccessat2"
FALLBACK_FUNCS = (
    "syscall.Faccessat",
    "internal/syscall/unix.Faccessat",
    "google3/third_party/golang/go_sys/unix/unix.faccessat",
)


def patch_in_body(body: bytes, arch: str = "aarch64") -> Tuple[str, int, int, int]:
    status, rel_off, c_old, c_new, _, _ = _syscall_common.patch_in_body_for_arch(
        body,
        aarch64_old=FACCESSAT2_IMM,
        aarch64_new=FACCESSAT_IMM,
        x86_64_old=X86_64_FACCESSAT2_NR,
        x86_64_new=X86_64_FACCESSAT_NR,
        arch=arch,
    )
    return status, rel_off, c_old, c_new


def apply(
    data: bytearray,
    verify: bool = False,
    dry_run: bool = False,
    allow_missing: bool = False,
) -> Tuple[bool, Dict[str, Any]]:
    return _syscall_common.apply_syscall_patch(
        data=data,
        patch_name="faccessat",
        func_name=FUNC_NAME,
        fallback_funcs=FALLBACK_FUNCS,
        aarch64_old=FACCESSAT2_IMM,
        aarch64_new=FACCESSAT_IMM,
        x86_64_old=X86_64_FACCESSAT2_NR,
        x86_64_new=X86_64_FACCESSAT_NR,
        fail_if_base0_missing_aarch64=True,
        verify=verify,
        dry_run=dry_run,
        allow_missing=allow_missing,
    )
