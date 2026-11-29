#!/usr/bin/env python3
"""
elf_arch.py - Validates ELF binary target architecture (AArch64 / x86_64).
"""
import argparse
import struct
import sys

EM_AARCH64 = 183  # 0x00B7
EM_X86_64 = 62    # 0x003E

ARCH_MACHINES = {
    "aarch64": EM_AARCH64,
    "arm64": EM_AARCH64,
    "x86_64": EM_X86_64,
    "x86-64": EM_X86_64,
    "amd64": EM_X86_64,
}


def normalize_arch(arch: str) -> str:
    key = (arch or "").strip().lower()
    if key in ("aarch64", "arm64"):
        return "aarch64"
    if key in ("x86_64", "x86-64", "amd64", "x64"):
        return "x86_64"
    raise ValueError(f"Unsupported expected architecture: {arch!r}")


def validate_arch(file_path: str, expected_arch: str = "aarch64") -> bool:
    norm_arch = normalize_arch(expected_arch)
    expected_machine = ARCH_MACHINES[norm_arch]

    with open(file_path, "rb") as f:
        # Read first 20 bytes to reach e_machine at offset 18
        data = f.read(20)

    if len(data) < 20:
        raise ValueError("File too short for ELF64 header")

    if data[:4] != b"\x7fELF":
        raise ValueError("Not an ELF binary")

    # e_machine is 2 bytes at offset 18 (0x12) in little-endian
    e_machine = struct.unpack("<H", data[18:20])[0]
    if e_machine != expected_machine:
        raise ValueError(
            f"Architecture mismatch: expected {norm_arch} ({expected_machine}), found {e_machine}"
        )

    return True


def validate_aarch64(file_path: str) -> bool:
    return validate_arch(file_path, "aarch64")


def main():
    parser = argparse.ArgumentParser(description="Validate ELF binary architecture.")
    parser.add_argument("binary_path", help="Path to ELF binary")
    parser.add_argument("expected_arch_pos", nargs="?", default=None, help="Optional expected arch (aarch64|x86_64)")
    parser.add_argument("--arch", default=None, help="Expected arch (aarch64|x86_64)")
    args = parser.parse_args()

    expected = args.arch or args.expected_arch_pos or "aarch64"
    try:
        if validate_arch(args.binary_path, expected):
            print(f"[OK] Architecture is {normalize_arch(expected)}")
            sys.exit(0)
    except Exception as e:
        print(f"[FAIL] {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
