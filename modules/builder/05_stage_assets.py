#!/usr/bin/env python3
"""
05_stage_assets.py - Stages runtime, web assets, and manifests into build/staging/assets.
"""
import argparse
import os
import shutil
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))
MODULES_DIR = os.path.join(PROJECT_ROOT, "modules")
if MODULES_DIR not in sys.path:
    sys.path.insert(0, MODULES_DIR)

from runner import prepare_runtime


def normalize_arch(arch=None):
    raw = (arch or os.environ.get("TARGET_ARCH") or "aarch64").strip().lower()
    if raw in ("x86_64", "x86-64", "amd64", "x64"):
        return "x86_64"
    if raw in ("aarch64", "arm64"):
        return "aarch64"
    raise ValueError(f"Unsupported architecture: {raw!r}")


def stage_assets(staging_dir, no_bypass=False, arch=None):
    no_bypass = no_bypass or (os.environ.get("NO_BYPASS") == "1") or (os.environ.get("SKIP_GATES") == "1")
    target_arch = normalize_arch(arch)
    assets_dir = os.path.join(staging_dir, "assets")
    runtime_dst = os.path.join(assets_dir, "runtime")
    web_dst = os.path.join(assets_dir, "web")
    os.makedirs(assets_dir, exist_ok=True)

    print(f"[*] Staging fully patched runtime assets (arch={target_arch}, no_bypass={no_bypass}) -> {runtime_dst}...")
    ok = prepare_runtime.prepare(dest_runtime_dir=runtime_dst, no_bypass=no_bypass, arch=target_arch)
    if not ok:
        raise RuntimeError("Failed to prepare and stage runtime assets!")

    web_src = os.path.join(PROJECT_ROOT, "web")
    if os.path.isdir(web_src):
        web_build_script = os.path.join(web_src, "build.sh")
        if os.path.isfile(web_build_script):
            print(f"[*] Building web bundles via {web_build_script}...")
            subprocess.check_call(["bash", web_build_script], cwd=PROJECT_ROOT)

        print(f"[*] Staging web assets from {web_src} -> {web_dst}...")
        if os.path.exists(web_dst):
            shutil.rmtree(web_dst)

        def web_ignore(directory, files):
            ignored = set()
            rel_dir = os.path.relpath(directory, web_src)
            if rel_dir == ".":
                for name in ("main.js", "src", "tests", "build.sh", "patch_main.py", "src.manifest"):
                    if name in files:
                        ignored.add(name)
            return ignored

        shutil.copytree(web_src, web_dst, ignore=web_ignore)
        print("[OK] Staged web assets.")

    env_src = os.path.join(PROJECT_ROOT, "env", "dist", "env")
    env_dst = os.path.join(assets_dir, "env")
    print(f"[*] Staging env assets ({target_arch}) from {env_src} -> {env_dst}...")
    manifest_file = os.path.join(env_src, "manifest.json")
    arch_marker = os.path.join(env_src, ".target_arch")
    staged_arch = None
    if os.path.isfile(arch_marker):
        with open(arch_marker, "r", encoding="utf-8") as af:
            staged_arch = af.read().strip()

    if not os.path.isfile(manifest_file) or target_arch == "x86_64" or staged_arch != target_arch:
        print(f"[*] Building env assets for {target_arch} (prev_arch={staged_arch})...")
        env_vars = os.environ.copy()
        env_vars["TARGET_ARCH"] = target_arch
        subprocess.check_call(
            ["bash", os.path.join(PROJECT_ROOT, "env", "build.sh"), "assets"],
            env=env_vars,
        )

    if os.path.exists(env_dst):
        shutil.rmtree(env_dst)
    shutil.copytree(env_src, env_dst, ignore=shutil.ignore_patterns(".target_arch"))
    print("[OK] Staged env assets.")

    print(f"[OK] Staged all assets into {assets_dir}")
    return assets_dir


def main():
    parser = argparse.ArgumentParser(description="Stage runtime, web, and env assets for APK.")
    parser.add_argument(
        "staging_dir",
        nargs="?",
        default=os.path.join(PROJECT_ROOT, "build", "staging"),
        help="Staging directory",
    )
    parser.add_argument("--arch", default=None, help="Target architecture (aarch64|x86_64)")
    parser.add_argument(
        "--no-bypass", "--nobypass", "--skip-gates", "--no-gates", "--standard",
        action="store_true",
        dest="no_bypass",
        help="Disable region and auth gate bypasses",
    )
    parser.add_argument(
        "--bypass", "--region-bypass", "--with-bypass",
        action="store_false",
        dest="no_bypass",
        help="Enable region and auth gate bypasses",
    )
    default_no_bypass = (os.environ.get("NO_BYPASS") == "1") or (os.environ.get("SKIP_GATES") == "1")
    parser.set_defaults(no_bypass=default_no_bypass)

    args = parser.parse_args()
    stage_assets(args.staging_dir, no_bypass=args.no_bypass, arch=args.arch)


if __name__ == "__main__":
    main()
