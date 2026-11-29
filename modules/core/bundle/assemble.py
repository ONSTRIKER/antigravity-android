#!/usr/bin/env python3
"""
assemble.py - High-level orchestrator assembling the complete runtime directory.
"""
import argparse
import os
import sys
from typing import Optional

# Local imports
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
MODULE_ROOT = os.path.dirname(SCRIPT_DIR)
sys.path.insert(0, SCRIPT_DIR)
sys.path.insert(0, os.path.join(MODULE_ROOT, "manifest"))

import layout
import manifest_builder
import pack_binaries
import pack_certs
import pack_libraries
import pack_seed


def normalize_arch(arch: Optional[str] = None) -> str:
    raw = (arch or os.environ.get("TARGET_ARCH") or "aarch64").strip().lower()
    if raw in ("x86_64", "x86-64", "amd64", "x64"):
        return "x86_64"
    if raw in ("aarch64", "arm64"):
        return "aarch64"
    raise ValueError(f"Unsupported architecture: {raw!r}")


def loader_name_for_arch(arch: str) -> str:
    return pack_binaries.loader_name_for_arch(arch)


def assemble_runtime(
    core_bin_path: str,
    module_root: str,
    out_dir: str,
    dry_run: bool = False,
    arch: Optional[str] = None,
    glibc_dir: Optional[str] = None,
) -> dict:
    resolved_arch = normalize_arch(arch)
    resolved_glibc_dir = glibc_dir or os.environ.get("AGY_GLIBC_DIR") or os.path.join(module_root, "glibc")
    loader_name = loader_name_for_arch(resolved_arch)
    loader_path = os.path.join(resolved_glibc_dir, loader_name)
    shims_dir = os.path.join(module_root, "shims")
    certs_dir = os.path.join(module_root, "certs")
    seed_dir = os.path.join(module_root, "seed")

    print(f"[*] Assembling runtime assets ({resolved_arch}) -> {out_dir}")
    print(f"    glibc_dir={resolved_glibc_dir}, loader={loader_name}")
    if dry_run:
        print("[*] (Dry-run mode: verifying inputs only)")
        assert os.path.isfile(core_bin_path), f"Missing core binary: {core_bin_path}"
        assert os.path.isfile(loader_path), f"Missing loader: {loader_path}"
        assert os.path.isdir(shims_dir), f"Missing shims: {shims_dir}"
        assert os.path.isdir(certs_dir), f"Missing certs: {certs_dir}"
        assert os.path.isdir(seed_dir), f"Missing seed: {seed_dir}"
        print("[OK] Dry-run passed. All inputs verified.")
        return {"dry_run": True}

    # 1. Create directory layout
    dirs = layout.create_layout(out_dir)

    # 2. Pack binaries and shims
    bins = pack_binaries.pack_binaries(core_bin_path, loader_path, shims_dir, dirs["bin"], arch=resolved_arch)
    print(f"  + Packed {len(bins)} binaries and shims")

    # 3. Pack libraries and network configs
    libs = pack_libraries.pack_libraries(resolved_glibc_dir, dirs["lib"])
    if not os.path.isdir(os.path.join(resolved_glibc_dir, "etc")):
        fallback_etc = os.path.join(module_root, "glibc", "etc")
        if os.path.isdir(fallback_etc):
            for fname in sorted(os.listdir(fallback_etc)):
                s_file = os.path.join(fallback_etc, fname)
                if os.path.isfile(s_file):
                    d_file = os.path.join(dirs["etc"], fname)
                    with open(s_file, "rb") as rf:
                        raw = rf.read().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
                    with open(d_file, "wb") as wf:
                        wf.write(raw)
                    libs.append(f"etc/{fname}")
    print(f"  + Packed {len(libs)} libraries and configs")

    # 4. Pack certificates
    certs = pack_certs.pack_certs(certs_dir, dirs["certs"])
    print(f"  + Packed {len(certs)} cert files")

    # 5. Pack seed
    seeds = pack_seed.pack_seed(seed_dir, dirs["seed"])
    print(f"  + Packed {len(seeds)} seed files")

    # 6. Generate manifest.json
    manifest_path = os.path.join(out_dir, "manifest.json")
    manifest = manifest_builder.build_manifest(out_dir, manifest_path)
    print(f"[OK] Assembled successfully. Manifest files: {len(manifest['files'])}")

    return manifest


def main():
    parser = argparse.ArgumentParser(description="Assemble runtime assets for Antigravity core.")
    parser.add_argument("--core-bin", required=True, help="Path to staged language_server binary")
    parser.add_argument("--module-root", default=MODULE_ROOT, help="Root path of modules/core")
    parser.add_argument("--out-dir", required=True, help="Destination directory (e.g. build/assets/runtime)")
    parser.add_argument("--arch", default=None, help="Target architecture (aarch64|x86_64)")
    parser.add_argument("--glibc-dir", default=None, help="Override glibc directory")
    parser.add_argument("--dry-run", action="store_true", help="Validate inputs without writing output")

    args = parser.parse_args()
    try:
        assemble_runtime(
            args.core_bin,
            args.module_root,
            args.out_dir,
            dry_run=args.dry_run,
            arch=args.arch,
            glibc_dir=args.glibc_dir,
        )
        sys.exit(0)
    except Exception as e:
        print(f"[FATAL] Assembly failed: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
