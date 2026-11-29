"""
_syscall_common.py - Shared AArch64 + x86_64 Go syscall retargeting helper.
"""
import os
import struct
import sys
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PATCHES_ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))
ENGINE_DIR = os.path.join(PATCHES_ROOT, "engine")
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

import elf_scanner
import pclntab_scanner

# Ordered by Go x86_64 ABIInternal preference, then ABI0 / general fallback encodings.
X86_64_TRAP_ENCODINGS: List[Tuple[str, bytes]] = [
    ("mov_eax", b"\xb8"),
    ("mov_edi", b"\xbf"),
    ("mov_rax", b"\x48\xc7\xc0"),
    ("mov_rdi", b"\x48\xc7\xc7"),
    ("mov_ebx", b"\xbb"),
    ("mov_ecx", b"\xb9"),
    ("mov_esi", b"\xbe"),
    ("mov_edx", b"\xba"),
    ("mov_r8d", b"\x41\xb8"),
    ("mov_r9d", b"\x41\xb9"),
    ("mov_r10d", b"\x41\xba"),
    ("mov_rsp0", b"\x48\xc7\x04\x24"),
    ("mov_esp0", b"\xc7\x04\x24"),
    ("push_imm32", b"\x68"),
]


def _patch_x86_64_body(body: bytes, old_nr: int, new_nr: int) -> Tuple[str, int, int, int, bytes, str]:
    old_le4 = struct.pack("<I", old_nr)
    new_le4 = struct.pack("<I", new_nr)

    for enc_name, prefix in X86_64_TRAP_ENCODINGS:
        old_pat = prefix + old_le4
        new_pat = prefix + new_le4
        c_old = body.count(old_pat)
        c_new = body.count(new_pat)
        if c_old == 0 and c_new == 0:
            continue
        if c_old == 1 and c_new == 0:
            return "patch", body.find(old_pat), c_old, c_new, new_pat, enc_name
        if c_old == 0 and c_new >= 1:
            has_other_old = any(body.count(p + old_le4) > 0 for _, p in X86_64_TRAP_ENCODINGS)
            if not has_other_old:
                return "already", body.find(new_pat), c_old, c_new, new_pat, enc_name
            continue
        return "ambiguous", -1, c_old, c_new, new_pat, enc_name

    return "ambiguous", -1, 0, 0, b"", "none"


def patch_in_body_for_arch(
    body: bytes,
    aarch64_old: int,
    aarch64_new: int,
    x86_64_old: int,
    x86_64_new: int,
    arch: str = "aarch64",
) -> Tuple[str, int, int, int, bytes, str]:
    if arch == "x86_64":
        return _patch_x86_64_body(body, x86_64_old, x86_64_new)

    old_enc = pclntab_scanner.encode_movz_x0(aarch64_old)
    new_enc = pclntab_scanner.encode_movz_x0(aarch64_new)
    c_old = body.count(old_enc)
    c_new = body.count(new_enc)

    if c_old == 1 and c_new == 0:
        return "patch", body.find(old_enc), c_old, c_new, new_enc, "movz_x0"
    if c_old == 0 and c_new >= 1:
        return "already", body.find(new_enc), c_old, c_new, new_enc, "movz_x0"
    return "ambiguous", -1, c_old, c_new, new_enc, "movz_x0"


def apply_syscall_patch(
    data: bytearray,
    patch_name: str,
    func_name: str,
    fallback_funcs: Tuple[str, ...],
    aarch64_old: int,
    aarch64_new: int,
    x86_64_old: int,
    x86_64_new: int,
    fail_if_base0_missing_aarch64: bool,
    verify: bool = False,
    dry_run: bool = False,
    allow_missing: bool = False,
) -> Tuple[bool, Dict[str, Any]]:
    bases = elf_scanner.find_elf_headers(data)
    if not bases:
        return False, {"name": patch_name, "error": "no_elf_found"}

    info: Dict[str, Any] = {
        "name": patch_name,
        "patched_sites": [],
        "already_sites": [],
    }
    ok = True
    matched_any = False

    for idx, base in enumerate(bases):
        region_end = bases[idx + 1] if idx + 1 < len(bases) else len(data)
        arch = elf_scanner.get_elf_arch(data, base) or "aarch64"
        text = elf_scanner.get_text_section(data, base)
        if text is None:
            continue
        text_off, _ = text
        pcln = pclntab_scanner.find_pclntab(data, base, region_end)
        if pcln is None:
            continue

        resolved_func = func_name
        found = pclntab_scanner.find_function(data, pcln, func_name)

        # On x86_64 Go builds, if the dedicated *at2 wrapper wasn't emitted, check fallback wrapper
        if found is None and arch == "x86_64":
            for fb in fallback_funcs:
                fb_found = pclntab_scanner.find_function(data, pcln, fb)
                if fb_found is not None and fb_found[1] > 0:
                    fb_start = text_off + fb_found[0]
                    fb_body = bytes(data[fb_start:fb_start + fb_found[1]])
                    fb_status, _, _, _, _, _ = patch_in_body_for_arch(
                        fb_body, aarch64_old, aarch64_new, x86_64_old, x86_64_new, arch="x86_64"
                    )
                    if fb_status in ("patch", "already"):
                        found = fb_found
                        resolved_func = fb
                        break

        if found is None:
            if arch == "aarch64":
                if fail_if_base0_missing_aarch64 and base == 0 and not allow_missing:
                    ok = False
            else:
                if base == 0:
                    diag = {
                        "base": hex(base),
                        "arch": arch,
                        "func": func_name,
                        "status": "function_not_in_pclntab",
                    }
                    info.setdefault("diagnostics", []).append(diag)
                    print(
                        f"  [DIAG] {patch_name} ({arch}): {func_name} not present in pclntab at base {hex(base)}",
                        file=sys.stderr,
                    )
            continue

        entry_off, size = found
        if size <= 0:
            ok = False
            info.setdefault("diagnostics", []).append({
                "base": hex(base),
                "arch": arch,
                "func": resolved_func,
                "status": "invalid_func_size",
                "size": size,
            })
            continue

        matched_any = True
        start = text_off + entry_off
        end = start + size
        body = bytes(data[start:end])
        status, rel_off, c_old, c_new, repl_bytes, enc_name = patch_in_body_for_arch(
            body, aarch64_old, aarch64_new, x86_64_old, x86_64_new, arch=arch
        )

        if status == "patch":
            file_off = start + rel_off
            info["patched_sites"].append(hex(file_off))
            if arch == "x86_64":
                info.setdefault("encodings", []).append(f"{resolved_func}:{enc_name}")
            if not verify and not dry_run:
                data[file_off:file_off + len(repl_bytes)] = repl_bytes
        elif status == "already":
            info["already_sites"].append(hex(start + rel_off))
            if arch == "x86_64":
                info.setdefault("encodings", []).append(f"{resolved_func}:{enc_name}")
        else:
            ok = False
            raw_imm = struct.pack("<I", x86_64_old if arch == "x86_64" else aarch64_old)
            raw_pos = body.find(raw_imm)
            diag = {
                "base": hex(base),
                "arch": arch,
                "func": resolved_func,
                "status": status,
                "encoding": enc_name,
                "c_old": c_old,
                "c_new": c_new,
                "body_len": len(body),
                "body_head_hex": body[:128].hex(),
                "raw_imm_offset": hex(start + raw_pos) if raw_pos >= 0 else None,
                "raw_imm_window_hex": body[max(0, raw_pos - 8):raw_pos + 16].hex() if raw_pos >= 0 else None,
            }
            info.setdefault("diagnostics", []).append(diag)
            print(
                f"  [DIAG] {patch_name} ({arch}) {status} in {resolved_func} "
                f"(enc={enc_name}, c_old={c_old}, c_new={c_new}, body[:128]={diag['body_head_hex']})",
                file=sys.stderr,
            )

    root_arch = elf_scanner.get_elf_arch(data, bases[0]) or "aarch64"

    if verify:
        if root_arch == "x86_64" and not matched_any:
            info["status"] = "skipped_not_emitted"
            return ok, info
        v_ok = ok and (len(info["already_sites"]) >= 1)
        info["status"] = "verified" if v_ok else "unverified"
        return v_ok, info

    if root_arch == "x86_64" and not matched_any and ok:
        info["status"] = "skipped_not_emitted"
        return True, info

    if dry_run:
        info["status"] = "dry_run" if len(info["patched_sites"]) > 0 else "already_patched"
    else:
        info["status"] = "patched" if len(info["patched_sites"]) > 0 else "already_patched"
    return ok, info
