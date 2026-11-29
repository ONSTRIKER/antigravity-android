#!/usr/bin/env python3
"""
patch_ld_linux_x86_64.py - Rewrites early SYS_access (21) in x86_64 ld-linux to SYS_faccessat (269).

Android's x86_64 Zygote seccomp filter traps legacy SYS_access (21) with SIGSYS (exit 159)
during ld-linux startup when probing ld.so.preload (before LD_PRELOAD constructors run).
"""
import argparse
import os
import re
import struct
import sys

EM_X86_64 = 62
BLOCK_SIZE = 48

# Exact 48-byte endbr64 __access wrapper in glibc x86_64 ld-linux (captures <disp32> to rtld_errno).
RAW_ACCESS_RE = re.compile(
    b"\xf3\x0f\x1e\xfa"                  # endbr64
    b"\xb8\x15\x00\x00\x00"              # mov eax, 21 (SYS_access)
    b"\x0f\x05"                          # syscall
    b"\x48\x3d\x00\xf0\xff\xff"          # cmp rax, -4096
    b"\x77\x05"                          # ja +5
    b"\xc3"                              # ret
    b"\x0f\x1f\x40\x00"                  # nop [rax+0]
    b"\xf7\xd8"                          # neg eax
    b"\x89\x05(.{4})"                    # mov [rip + disp32], eax
    b"\xb8\xff\xff\xff\xff"              # mov eax, -1
    b"\xc3"                              # ret
    b"\x66\x2e\x0f\x1f\x84\x00\x00\x00\x00\x00",  # 10-byte nop
    re.S,
)

PATCHED_ACCESS_RE = re.compile(
    b"\xf3\x0f\x1e\xfa"                  # endbr64
    b"\x89\xf2"                          # mov edx, esi (mode)
    b"\x48\x89\xfe"                      # mov rsi, rdi (pathname)
    b"\xbf\x9c\xff\xff\xff"              # mov edi, -100 (AT_FDCWD)
    b"\xb8\x0d\x01\x00\x00"              # mov eax, 269 (SYS_faccessat)
    b"\x0f\x05"                          # syscall
    b"\x48\x3d\x00\xf0\xff\xff"          # cmp rax, -4096
    b"\x77\x01"                          # ja +1
    b"\xc3"                              # ret
    b"\xf7\xd8"                          # neg eax
    b"\x89\x05(.{4})"                    # mov [rip + new_disp32], eax
    b"\xb8\xff\xff\xff\xff"              # mov eax, -1
    b"\xc3"                              # ret
    b"\x90\x90\x90\x90",                 # 4-byte nop pad
    re.S,
)

RAW_SYS_ACCESS_INSN = b"\xb8\x15\x00\x00\x00\x0f\x05"


def _exec_ranges(data: bytes):
    if len(data) < 64 or data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise ValueError("Not a valid little-endian ELF64 binary")
    e_machine = struct.unpack_from("<H", data, 18)[0]
    if e_machine != EM_X86_64:
        raise ValueError(f"Expected EM_X86_64 ({EM_X86_64}), got {e_machine}")
    e_phoff = struct.unpack_from("<Q", data, 0x20)[0]
    e_phentsize, e_phnum = struct.unpack_from("<HH", data, 0x36)
    ranges = []
    for i in range(e_phnum):
        off = e_phoff + i * e_phentsize
        p_type, p_flags, p_offset, _, _, p_filesz, _ = struct.unpack_from("<IIQQQQQ", data, off)
        if p_type == 1 and (p_flags & 1) and p_filesz > 0:
            ranges.append((p_offset, min(len(data), p_offset + p_filesz)))
    if not ranges:
        raise ValueError("No executable PT_LOAD segments found")
    return ranges


def patch_ld_linux(path: str, verify_only: bool = False) -> bool:
    with open(path, "rb") as f:
        data = bytearray(f.read())

    ranges = _exec_ranges(data)
    raw_matches = []
    patched_matches = []
    stray_access = []

    for start, end in ranges:
        seg = bytes(data[start:end])
        for m in RAW_ACCESS_RE.finditer(seg):
            raw_matches.append((start + m.start(), m.group(1)))
        for m in PATCHED_ACCESS_RE.finditer(seg):
            patched_matches.append((start + m.start(), m.group(1)))

    if len(raw_matches) == 0 and len(patched_matches) == 1:
        for start, end in ranges:
            if RAW_SYS_ACCESS_INSN in data[start:end]:
                raise RuntimeError("Found unexpected raw SYS_access instruction in executable segment")
        print(f"[OK] {path} already patched (SYS_access -> SYS_faccessat at 0x{patched_matches[0][0]:x})")
        return True

    if len(raw_matches) != 1 or len(patched_matches) != 0:
        raise RuntimeError(
            f"Unexpected __access signature counts in {path}: "
            f"raw={len(raw_matches)}, patched={len(patched_matches)}"
        )

    if verify_only:
        raise RuntimeError(f"{path} has unpatched SYS_access at 0x{raw_matches[0][0]:x}")

    off, orig_disp_bytes = raw_matches[0]
    orig_disp32 = struct.unpack("<i", orig_disp_bytes)[0]
    new_disp32 = orig_disp32 - 6
    new_disp_bytes = struct.pack("<i", new_disp32)

    replacement = (
        b"\xf3\x0f\x1e\xfa"
        b"\x89\xf2"
        b"\x48\x89\xfe"
        b"\xbf\x9c\xff\xff\xff"
        b"\xb8\x0d\x01\x00\x00"
        b"\x0f\x05"
        b"\x48\x3d\x00\xf0\xff\xff"
        b"\x77\x01"
        b"\xc3"
        b"\xf7\xd8"
        b"\x89\x05" + new_disp_bytes +
        b"\xb8\xff\xff\xff\xff"
        b"\xc3"
        b"\x90\x90\x90\x90"
    )
    assert len(replacement) == BLOCK_SIZE, f"Replacement length {len(replacement)} != {BLOCK_SIZE}"
    data[off:off + BLOCK_SIZE] = replacement

    for start, end in ranges:
        if RAW_SYS_ACCESS_INSN in data[start:end]:
            stray_access.append(start)
    if stray_access:
        raise RuntimeError("Stray raw SYS_access instructions remain in executable segments")

    with open(path, "wb") as f:
        f.write(data)
    print(f"[OK] Patched {path} at 0x{off:x}: SYS_access (21) -> SYS_faccessat (269), rtld_errno disp 0x{orig_disp32:x} -> 0x{new_disp32:x}")
    return True


def main():
    parser = argparse.ArgumentParser(description="Patch early SYS_access in x86_64 ld-linux-x86-64.so.2")
    parser.add_argument("loader", help="Path to ld-linux-x86-64.so.2")
    parser.add_argument("--verify", action="store_true", help="Verify already patched")
    args = parser.parse_args()
    patch_ld_linux(args.loader, verify_only=args.verify)


if __name__ == "__main__":
    main()
