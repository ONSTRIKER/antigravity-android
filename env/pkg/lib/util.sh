#!/data/data/com.agy/files/usr/bin/bash
# util.sh -- shared helpers for pkg.

PKG_VERSION="0.1.0"

: "${PREFIX:?PREFIX must be exported by the AGY shell profile or pkg wrapper}"
PKG_ROOT="${PKG_ROOT:-$PREFIX/var/lib/pkg}"
PKG_DB="$PKG_ROOT/installed"
PKG_CACHE="$PKG_ROOT/cache"
PKG_INDEX="$PKG_ROOT/index"
PKG_ETC="$PREFIX/etc/pkg"

# TLS trust: the overlay ships the bundle at $PREFIX/etc/tls/cert.pem. Termux's
# curl is compiled with a /data/data/com.termux/... default, so point it at ours.
PKG_CERT="$PREFIX/etc/tls/cert.pem"
export SSL_CERT_FILE="$PKG_CERT"
export CURL_CA_BUNDLE="$PKG_CERT"
export OPENSSL_CONF="${OPENSSL_CONF:-$PREFIX/etc/tls/openssl.cnf}"

log()  { printf 'pkg: %s\n' "$*" >&2; }
warn() { printf 'pkg: warn: %s\n' "$*" >&2; }
die()  { printf 'pkg: error: %s\n' "$*" >&2; exit 1; }

ensure_dirs() { mkdir -p "$PKG_DB" "$PKG_CACHE" "$PKG_INDEX" "$PKG_ROOT/tmp"; }

# rewrite_prefix [FILES_OR_DIRS...] -- rewrite legacy /data/data and modern
# /data/user/<id> app-private paths to the active $PREFIX. Every occurrence is
# replaced, not only the shebang, so helper bodies and generated .list files
# work after extraction. Text-only, no symlink traversal, idempotent.
# Accepts file/dir paths as arguments, or list of file paths via stdin (newline
# or null-separated). If no targets are provided or stdin is empty, scans $PREFIX.
rewrite_prefix() {
    local f esc pattern='/data/(data|user/[0-9]+)/[^/]*/files/usr'
    # Escape sed-replacement metacharacters in $PREFIX (never expected, cheap).
    esc="$(printf '%s' "$PREFIX" | sed 's/[\\&@]/\\&/g')"

    local targets=("$@")
    local from_stdin=0
    if [ "${#targets[@]}" -eq 0 ]; then
        if [ ! -t 0 ]; then
            from_stdin=1
            # Read targets from stdin
            local item
            while IFS= read -r item; do
                [ -n "$item" ] && targets+=("$item")
            done
        fi
    fi

    # Fall back to $PREFIX only if no arguments were given and not piped from stdin
    if [ "${#targets[@]}" -eq 0 ] && [ "$from_stdin" -eq 0 ]; then
        targets=("$PREFIX")
    fi

    # Separate existing regular files, symlinks, and directories.
    # When paths arrive via stdin (e.g. a .deb file manifest), files are already
    # enumerated individually, so skip directory entries to avoid recursively
    # scanning all of $PREFIX/lib, $PREFIX/share, etc. on every package unpack.
    local files=() links=() dirs=() t link_dst new_dst
    for t in "${targets[@]}"; do
        if [ -L "$t" ]; then
            links+=("$t")
        elif [ -f "$t" ]; then
            files+=("$t")
        elif [ -d "$t" ] && [ "$from_stdin" -eq 0 ]; then
            dirs+=("$t")
        fi
    done

    # 1. Process explicit symlinks
    for t in "${links[@]}"; do
        link_dst="$(readlink "$t" 2>/dev/null)" || continue
        new_dst="$(printf '%s' "$link_dst" | sed -E "s@$pattern@$esc@g")"
        if [ -n "$new_dst" ] && [ "$new_dst" != "$link_dst" ]; then
            ln -snf "$new_dst" "$t" 2>/dev/null || true
        fi
    done

    # 2. Process explicit regular files directly
    if [ "${#files[@]}" -gt 0 ]; then
        grep -IlZ -E -e "$pattern" -- "${files[@]}" 2>/dev/null \
            | while IFS= read -r -d '' f; do
                sed -i -E "s@$pattern@$esc@g" "$f" 2>/dev/null || true
            done
    fi

    # 3. Process directories recursively (regular files + symlinks)
    if [ "${#dirs[@]}" -gt 0 ]; then
        grep -rIlZ -E -e "$pattern" -- "${dirs[@]}" 2>/dev/null \
            | while IFS= read -r -d '' f; do
                sed -i -E "s@$pattern@$esc@g" "$f" 2>/dev/null || true
            done
        find "${dirs[@]}" -type l -print0 2>/dev/null \
            | while IFS= read -r -d '' f; do
                link_dst="$(readlink "$f" 2>/dev/null)" || continue
                new_dst="$(printf '%s' "$link_dst" | sed -E "s@$pattern@$esc@g")"
                if [ -n "$new_dst" ] && [ "$new_dst" != "$link_dst" ]; then
                    ln -snf "$new_dst" "$f" 2>/dev/null || true
                fi
            done
    fi
}


load_conf() {
    [ -f "$PKG_ETC/repo.conf" ] && . "$PKG_ETC/repo.conf"
    : "${PKG_REPOS:=https://packages.termux.dev/apt/termux-main}"
    : "${PKG_CHANNEL:=stable}"
    : "${PKG_COMPONENT:=main}"
    if [ -z "${PKG_ARCH:-}" ]; then
        case "${TARGET_ARCH:-$(uname -m 2>/dev/null)}" in
            x86_64|amd64) PKG_ARCH="x86_64" ;;
            *) PKG_ARCH="aarch64" ;;
        esac
    fi
    : "${PKG_ARCH:=aarch64}"
    # data.tar paths are ./data/data/com.<id>/files/usr/... -> 6 components.
    # deb_files strips by component count, not by a hardcoded prefix string.
    : "${PKG_DEB_STRIP:=6}"
}
