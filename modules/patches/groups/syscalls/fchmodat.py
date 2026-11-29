"""
fchmodat.py - Retargets Android-seccomp-trapped syscall.fchmodat2:
- AArch64: MOVZ X0, #452 (0xd2803880) -> MOVZ X0, #53 (0xd28006a0).
- x86_64:  SYS_fchmodat2 (452 / 0x1c4) -> SYS_fchmodat (268 / 0x10c).
"""
import os
import sys
from typing import Any, Dict, Tuple

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import _syscall_common

FCHMODAT2_IMM = 452
FCHMODAT_IMM = 53
X86_64_FCHMODAT2_NR = 452
X86_64_FCHMODAT_NR = 268
FUNC_NAME = "syscall.fchmodat2"
FALLBACK_FUNCS = (
    "syscall.Fchmodat",
    "internal/syscall/unix.Fchmodat",
)


def patch_in_body(body: bytes, arch: str = "aarch64") -> Tuple[str, int, int, int]:
    status, rel_off, c_old, c_new, _, _ = _syscall_common.patch_in_body_for_arch(
        body,
        aarch64_old=FCHMODAT2_IMM,
        aarch64_new=FCHMODAT_IMM,
        x86_64_old=X86_64_FCHMODAT2_NR,
        x86_64_new=X86_64_FCHMODAT_NR,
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
        patch_name="fchmodat",
        func_name=FUNC_NAME,
        fallback_funcs=FALLBACK_FUNCS,
        aarch64_old=FCHMODAT2_IMM,
        aarch64_new=FCHMODAT_IMM,
        x86_64_old=X86_64_FCHMODAT2_NR,
        x86_64_new=X86_64_FCHMODAT_NR,
        fail_if_base0_missing_aarch64=False,
        verify=verify,
        dry_run=dry_run,
        allow_missing=allow_missing,
    )
