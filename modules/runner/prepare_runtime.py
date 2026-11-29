#!/usr/bin/env python3
"""
prepare_runtime.py - Assembles a fully patched, verified runtime in destination path.
"""
import argparse
import hashlib
import os
import shutil
import sys
import tempfile

RUNNER_DIR = os.path.dirname(os.path.abspath(__file__))
MODULES_DIR = os.path.dirname(RUNNER_DIR)
sys.path.insert(0, os.path.join(MODULES_DIR, "core", "unpack"))
sys.path.insert(0, os.path.join(MODULES_DIR, "core", "bundle"))
sys.path.insert(0, os.path.join(MODULES_DIR, "core", "manifest"))
sys.path.insert(0, os.path.join(MODULES_DIR, "patches"))

import assemble
import extractor
import manifest_verifier
import pipeline

PRISTINE_AARCH64_ARCHIVE_SHA = "ad26522bf8d1311152dabeb88d8a4f790e88c4485e114a6b2a2ab50b1d815c37"
TARGET_SHA_FULL = "509c14821d5c211a71dd5f345cd3388f3a979da01766e8770bddd3960eac066e"
TARGET_SHA_NO_BYPASS = "454f50f48856f6e2c091f435d372546de8115011a5d5abb7e054311c3f12764c"
DEFAULT_DEST = "/data/user/0/com.agy/files/standalone_runtime"


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest().lower()


def prepare(dest_runtime_dir: str = DEFAULT_DEST, no_bypass: bool = False, arch: str = None) -> bool:
    no_bypass = no_bypass or (os.environ.get("NO_BYPASS") == "1") or (os.environ.get("SKIP_GATES") == "1")
    resolved_arch = assemble.normalize_arch(arch)

    print("=" * 60)
    print(f"  PREPARING NEW MODULAR RUNTIME [{resolved_arch}] {'[NO BYPASS]' if no_bypass else '[WITH BYPASS]'}")
    print("=" * 60)

    dest_runtime_dir = os.path.abspath(dest_runtime_dir)
    core_dir = os.path.join(MODULES_DIR, "core")
    archive_path = os.environ.get("AGY_CORE_ARCHIVE") or os.path.join(core_dir, "pristine", "language_server.tar.gz")
    glibc_dir = os.environ.get("AGY_GLIBC_DIR") or os.path.join(core_dir, "glibc")

    if not os.path.isfile(archive_path):
        raise FileNotFoundError(f"Core archive not found: {archive_path}")

    orig_sha = _sha256_file(archive_path)
    is_pristine_aarch64 = (resolved_arch == "aarch64" and orig_sha == PRISTINE_AARCH64_ARCHIVE_SHA)

    tmp_dir = tempfile.mkdtemp(prefix="agy_staging_")
    app_base = (
        "/data/user/0/com.agy.dev"
        if os.path.exists("/data/user/0/com.agy.dev") and os.access("/data/user/0/com.agy.dev", os.W_OK)
        else "/data/user/0/com.agy"
    )
    cache_dir = os.environ.get(
        "AGY_CACHE_DIR",
        os.path.join(app_base, "cache") if os.access(app_base, os.W_OK) else os.path.join(tempfile.gettempdir(), "agy_cache"),
    )
    os.makedirs(cache_dir, exist_ok=True)

    cache_tag = f"language_server_patched_{resolved_arch}_{orig_sha[:8]}_{'nobypass' if no_bypass else 'bypass'}"
    cached_patched = os.path.join(cache_dir, cache_tag)
    cached_sha_file = cached_patched + ".sha256"

    try:
        staged_bin = os.path.join(tmp_dir, "language_server")
        cache_valid = False
        expected_aarch64_sha = (TARGET_SHA_NO_BYPASS if no_bypass else TARGET_SHA_FULL) if is_pristine_aarch64 else None

        if os.path.isfile(cached_patched):
            cached_sha = _sha256_file(cached_patched)
            if expected_aarch64_sha is not None:
                if cached_sha == expected_aarch64_sha:
                    cache_valid = True
            elif os.path.isfile(cached_sha_file):
                with open(cached_sha_file, "r", encoding="utf-8") as sf:
                    recorded = sf.read().strip().lower()
                if recorded == cached_sha and pipeline.run_pipeline(
                    cached_patched, dry_run=False, verify=True, allow_missing=False, skip_gates=no_bypass
                ):
                    cache_valid = True

            if cache_valid:
                print(f"\n[1-2/4] Reusing cached patched core ({resolved_arch}, SHA-256: {cached_sha[:8]}...)...")
                shutil.copyfile(cached_patched, staged_bin)
            else:
                print(f"\n[!] Cached core SHA mismatch or unverified; re-patching...")

        if not cache_valid:
            # 1. Extract pristine core to temporary staging area
            print(f"\n[1/4] Extracting core archive ({archive_path})...")
            extractor.extract_core(archive_path, staged_bin)
            print(f"  [OK] Extracted: {os.path.getsize(staged_bin):,} bytes")

            # 2. Apply patch modules
            print(f"\n[2/4] Applying modules/patches pipeline (arch={resolved_arch}, skip_gates={no_bypass})...")
            ok_patch = pipeline.run_pipeline(staged_bin, dry_run=False, verify=False, allow_missing=False, skip_gates=no_bypass)
            assert ok_patch, "Patch pipeline failed!"
            patched_sha = _sha256_file(staged_bin)
            if expected_aarch64_sha is not None:
                assert patched_sha == expected_aarch64_sha, (
                    f"Patched ARM64 SHA mismatch: {patched_sha} != {expected_aarch64_sha}"
                )
            print("  [OK] Patches applied and verified.")
            try:
                shutil.copyfile(staged_bin, cached_patched)
                with open(cached_sha_file, "w", encoding="utf-8") as sf:
                    sf.write(patched_sha + "\n")
            except Exception:
                pass

        # 3. Assemble full runtime assets into destination
        print(f"\n[3/4] Assembling runtime assets ({resolved_arch}) -> {dest_runtime_dir}...")
        if os.path.exists(dest_runtime_dir):
            shutil.rmtree(dest_runtime_dir)

        manifest = assemble.assemble_runtime(
            staged_bin,
            core_dir,
            dest_runtime_dir,
            arch=resolved_arch,
            glibc_dir=glibc_dir,
        )
        print(f"  [OK] Runtime assembled with {len(manifest['files'])} files.")

        # 4. Verify cryptographic manifest
        print("\n[4/4] Verifying destination integrity...")
        manifest_path = os.path.join(dest_runtime_dir, "manifest.json")
        ok_verify = manifest_verifier.verify_manifest(manifest_path, dest_runtime_dir)
        assert ok_verify, "Manifest verification failed on assembled runtime!"
        print("  [OK] Cryptographic manifest verified 100% byte-for-byte.")

        print("\n" + "=" * 60)
        print(f"  RUNTIME PREPARED AND READY FOR EXECUTION! [{resolved_arch}] {'[NO BYPASS]' if no_bypass else ''}")
        print("=" * 60 + "\n")
        return True

    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description="Prepare patched standalone Antigravity runtime.")
    parser.add_argument("dest", nargs="?", default=DEFAULT_DEST, help="Destination runtime directory")
    parser.add_argument("--arch", default=None, help="Target architecture (aarch64|x86_64)")
    parser.add_argument(
        "--no-bypass", "--nobypass", "--skip-gates", "--no-gates",
        action="store_true",
        dest="no_bypass",
        help="Disable gate bypass patches",
    )
    args = parser.parse_args()
    ok = prepare(args.dest, no_bypass=args.no_bypass, arch=args.arch)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
