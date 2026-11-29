#!/usr/bin/env bash
# build.sh -- pack the env workspace into APK assets (host build).
#   build.sh bootstrap   bootstrap-<arch>.zip -> bootstrap.tar.gz (symlinks+modes)
#   build.sh assets      stage pkg/overlay/bootstrap into dist/env (1:1)
#   build.sh all
set -eo pipefail

ENV_DIR="$(cd "$(dirname "$0")" && pwd)"
ASSETS="${ASSETS:-$ENV_DIR/dist}"

TARGET_ARCH="${TARGET_ARCH:-aarch64}"
case "$TARGET_ARCH" in
    aarch64|arm64)
        TARGET_ARCH="aarch64"
        ;;
    x86_64|x86-64|amd64|x64)
        TARGET_ARCH="x86_64"
        ;;
    *)
        printf 'build: unsupported TARGET_ARCH: %s\n' "$TARGET_ARCH" >&2
        exit 1
        ;;
esac
export TARGET_ARCH

if python3 -c "import sys" >/dev/null 2>&1; then
    PYTHON="python3"
elif python -c "import sys" >/dev/null 2>&1; then
    PYTHON="python"
else
    printf 'build: python3 not found\n' >&2
    exit 1
fi

log() { printf 'build: %s\n' "$*" >&2; }

bootstrap_tar_path() {
    if [ "$TARGET_ARCH" = "x86_64" ]; then
        printf '%s\n' "$ENV_DIR/bootstrap/bootstrap-x86_64.tar.gz"
    else
        printf '%s\n' "$ENV_DIR/bootstrap/bootstrap.tar.gz"
    fi
}

build_bootstrap_tar() {
    local zip out
    if [ "$TARGET_ARCH" = "x86_64" ]; then
        zip="${AGY_BOOTSTRAP_ZIP:-$ENV_DIR/bootstrap/bootstrap-x86_64.zip}"
    else
        zip="${AGY_BOOTSTRAP_ZIP:-$ENV_DIR/bootstrap/bootstrap-aarch64.zip}"
    fi
    out="$(bootstrap_tar_path)"
    [ -f "$zip" ] || { log "missing $zip"; return 1; }

    local extra_args=()
    if [ -n "${AGY_EXTRA_DEBS_DIR:-}" ]; then
        for deb in "$AGY_EXTRA_DEBS_DIR"/*.deb; do
            [ -f "$deb" ] && extra_args+=("--extra-deb" "$deb")
        done
    elif [ "$TARGET_ARCH" = "aarch64" ]; then
        for deb in "$ENV_DIR/packages"/*.deb; do
            [ -f "$deb" ] && extra_args+=("--extra-deb" "$deb")
        done
    fi

    "$PYTHON" -B "$ENV_DIR/scripts/pack_bootstrap.py" --arch "$TARGET_ARCH" --zip "$zip" --out "$out" "${extra_args[@]}"
    log "bootstrap ($TARGET_ARCH): $(du -h "$out" | cut -f1)"
}

pack_assets() {
    local bootstrap_tar
    bootstrap_tar="$(bootstrap_tar_path)"
    if [ "$TARGET_ARCH" = "x86_64" ] || [ ! -f "$bootstrap_tar" ]; then
        build_bootstrap_tar
    fi

    rm -rf "$ASSETS"; mkdir -p "$ASSETS/env/bootstrap"
    cp -a "$ENV_DIR/pkg"     "$ASSETS/env/pkg"
    cp -a "$ENV_DIR/overlay" "$ASSETS/env/overlay"
    cp -f "$bootstrap_tar" "$ASSETS/env/bootstrap/bootstrap.tar.gz"
    [ -f "$ENV_DIR/seed-packages.txt" ] && cp -f "$ENV_DIR/seed-packages.txt" "$ASSETS/env/seed-packages.txt" || true

    if [ "$TARGET_ARCH" = "x86_64" ]; then
        log "applying x86_64 staged overlay/pkg adjustments..."
        if [ -f "$ASSETS/env/overlay/etc/pkg/repo.conf" ]; then
            sed -i 's/PKG_ARCH=aarch64/PKG_ARCH=x86_64/g' "$ASSETS/env/overlay/etc/pkg/repo.conf"
        fi
        if [ -f "$ASSETS/env/pkg/lib/util.sh" ]; then
            sed -i 's/PKG_ARCH="aarch64"/PKG_ARCH="x86_64"/g; s/PKG_ARCH:=aarch64/PKG_ARCH:=x86_64/g' "$ASSETS/env/pkg/lib/util.sh"
        fi
        if [ -f "$ASSETS/env/pkg/lib/db.sh" ]; then
            sed -i 's/default_arch="aarch64"/default_arch="x86_64"/g; s/arch:-aarch64/arch:-x86_64/g' "$ASSETS/env/pkg/lib/db.sh"
        fi
        # Remove ARM64 libtermux-exec.so so bootstrap-x86_64.zip's native x86_64 binary is preserved
        rm -f "$ASSETS/env/overlay/lib/libtermux-exec.so"
    fi

    # Strip any __pycache__/*.pyc and normalize CRLF -> LF on staged text/scripts
    "$PYTHON" -B "$ENV_DIR/scripts/sanitize_stage.py" "$ASSETS/env/pkg" "$ASSETS/env/overlay" \
        $( [ -f "$ASSETS/env/seed-packages.txt" ] && printf '%s' "$ASSETS/env/seed-packages.txt" )
    "$PYTHON" -B "$ENV_DIR/scripts/make_manifest.py" "$ASSETS/env"
    printf '%s\n' "$TARGET_ARCH" > "$ASSETS/env/.target_arch"
    log "assets ($TARGET_ARCH) -> $ASSETS"
    find "$ASSETS" -maxdepth 3 | sed 's/^/  /' >&2
}

case "${1:-all}" in
    bootstrap) build_bootstrap_tar ;;
    assets)    pack_assets ;;
    all)       pack_assets ;;
    *) printf 'usage: build.sh [bootstrap|assets|all]\n' >&2; exit 1 ;;
esac
