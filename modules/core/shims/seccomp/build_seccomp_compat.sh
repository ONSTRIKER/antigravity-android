#!/usr/bin/env bash
# build_seccomp_compat.sh - Compiles libseccomp_compat.so (x86_64) with clang + lld.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$SCRIPT_DIR/seccomp_compat_x86_64.c"
OUT="${1:-$SCRIPT_DIR/libseccomp_compat.so}"

mkdir -p "$(dirname "$OUT")"

clang \
  --target=x86_64-unknown-linux-gnu \
  -fuse-ld=lld \
  -O2 \
  -fPIC \
  -shared \
  -nostdlib \
  -ffreestanding \
  -fno-builtin \
  -fno-stack-protector \
  -mno-red-zone \
  -Wall -Wextra -Werror \
  -Wl,-soname,libseccomp_compat.so \
  -o "$OUT" \
  "$SRC"

chmod 755 "$OUT"
echo "[OK] Built $OUT ($(wc -c < "$OUT") bytes)"
