#!/usr/bin/env python3
"""
verify_pipeline.py - Comprehensive end-to-end verification pipeline for the new Core module.
Validates:
1. Declarative specifications and hashes
2. Unpack & extraction of pristine archive
3. ELF headers, 64-bit architecture (AArch64), and machine flags
4. Complete runtime directory assembly
5. Cryptographic manifest generation and verification
"""
import argparse
import sys
import os
import tempfile
import shutil

CORE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(CORE_DIR, "unpack"))
sys.path.insert(0, os.path.join(CORE_DIR, "validate"))
sys.path.insert(0, os.path.join(CORE_DIR, "manifest"))
sys.path.insert(0, os.path.join(CORE_DIR, "bundle"))

import archive_detector
import extractor
import elf_header
import elf_arch
import elf_compat
import checksum_checker
import assemble
import manifest_verifier

PRISTINE_AARCH64_ARCHIVE_SHA = "ad26522bf8d1311152dabeb88d8a4f790e88c4485e114a6b2a2ab50b1d815c37"


def run_pipeline(arch: str = None):
    resolved_arch = assemble.normalize_arch(arch)
    archive_path = os.environ.get("AGY_CORE_ARCHIVE") or os.path.join(CORE_DIR, "pristine", "language_server.tar.gz")
    glibc_dir = os.environ.get("AGY_GLIBC_DIR") or os.path.join(CORE_DIR, "glibc")
    loader_name = assemble.loader_name_for_arch(resolved_arch)

    print("=" * 60)
    print(f"  ANTIGRAVITY NEW CORE VERIFICATION PIPELINE ({resolved_arch})")
    print("=" * 60)

    # 1. Check specs
    print("\n[Step 1/5] Verifying Core Specs and Archive Hash...")
    assert os.path.isfile(archive_path), f"Missing archive: {archive_path}"

    if resolved_arch == "aarch64" and not os.environ.get("AGY_CORE_ARCHIVE"):
        checksum_checker.verify_checksum(archive_path, PRISTINE_AARCH64_ARCHIVE_SHA)
        print("  [OK] Pristine archive SHA-256 match confirmed.")
    else:
        print(f"  [OK] Using core archive override ({resolved_arch}): {archive_path}")

    # Detect archive format
    fmt = archive_detector.detect_type(archive_path)
    assert fmt in ("tar_gz", "elf"), f"Unexpected archive format: {fmt}"
    print(f"  [OK] Archive format detected: {fmt}")

    # 2. Extract into isolated sandbox
    tmp_dir = tempfile.mkdtemp(prefix="agy_core_val_")
    try:
        print("\n[Step 2/5] Extracting pristine language_server into clean sandbox...")
        staged_bin = os.path.join(tmp_dir, "staged", "language_server")
        extractor.extract_core(archive_path, staged_bin)
        size_bytes = os.path.getsize(staged_bin)
        print(f"  [OK] Extracted core binary: {size_bytes:,} bytes")

        # 3. ELF & Architecture Validation
        print(f"\n[Step 3/5] Validating ELF headers and {resolved_arch} ABI...")
        elf_header.validate_elf_header(staged_bin)
        print("  [OK] ELF Magic: valid 64-bit Little-Endian")

        elf_arch.validate_arch(staged_bin, resolved_arch)
        print(f"  [OK] Architecture: {resolved_arch}")

        elf_type = elf_compat.validate_executable_type(staged_bin)
        print(f"  [OK] Executable Type: {elf_type}")

        # Validate loader
        loader_path = os.path.join(glibc_dir, loader_name)
        elf_header.validate_elf_header(loader_path)
        elf_arch.validate_arch(loader_path, resolved_arch)
        print(f"  [OK] Loader ({loader_name}): valid {resolved_arch} dynamic linker")

        # 4. Assemble runtime
        print("\n[Step 4/5] Assembling full runtime package in sandbox...")
        rt_out = os.path.join(tmp_dir, "assets", "runtime")
        manifest = assemble.assemble_runtime(
            staged_bin, CORE_DIR, rt_out, dry_run=False, arch=resolved_arch, glibc_dir=glibc_dir
        )
        total_files = len(manifest["files"])
        print(f"  [OK] Assembled runtime with {total_files} tracked components.")

        # 5. Manifest verification
        print("\n[Step 5/5] Cryptographic verification against generated manifest.json...")
        manifest_file = os.path.join(rt_out, "manifest.json")
        ok = manifest_verifier.verify_manifest(manifest_file, rt_out)
        assert ok, "Manifest verification failed!"
        print("  [OK] All hashes match 100% byte-for-byte!")

        print("\n" + "=" * 60)
        print("  SUCCESS: NEW CORE MODULE FULLY VALIDATED AND READY!")
        print("=" * 60 + "\n")

    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify Antigravity core module pipeline.")
    parser.add_argument("--arch", default=None, help="Target architecture (aarch64|x86_64)")
    args = parser.parse_args()
    try:
        run_pipeline(arch=args.arch)
        sys.exit(0)
    except Exception as e:
        print(f"\n[FATAL] Pipeline failed: {e}", file=sys.stderr)
        sys.exit(1)
