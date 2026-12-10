# Antigravity for Android (`antigravity-android`) Engineering Guardrails

These rules apply whenever editing, building, testing, or releasing `ONSTRIKER/antigravity-android` across both target devices: **Galaxy Z Fold 8 (`aarch64`, User 0)** and **Googlebook Intel Core Ultra 5 (`x86_64`, User 10, branch `x86_64-port`)**.

## 1. Dual-Arch Parity (`aarch64` main <-> `x86_64-port`)
- Before changing `CoreInstaller`, `EnvInstaller`, `ShellBridgeInstaller`, `RuntimeManager`, or `modules/builder/*`, inspect `git diff main..origin/x86_64-port` to verify compatibility with Googlebook's `termux-glibc` + `libseccomp_compat` layout and User 10 paths.
- Never install an `aarch64` release APK onto `x86_64` Googlebook (`bash build.sh --arch x86_64` is required on `x86_64-port`).
- Never advise clearing app data/storage on `com.agy` to recover from a runtime unpack error (that wipes `~/.gemini`); fix the unpacker/installer and upgrade in place via `pm install -r`.

## 2. Symlink-Safe & Read-Only-Safe Filesystem Wipes (Java)
- Never use Java `File.exists()` + `File.delete()` alone to recursively wipe Linux/Android directory trees (such as `files/runtime/`). `File.exists()` follows symlinks and returns `false` on dangling symlinks, leaving them behind and causing `ENOTEMPTY` on parent directories.
- Always use `android.system.Os.lstat()` + `OsConstants.S_ISLNK()` to detect symlinks without following them, validate symlink safety via the **parent's** canonical path, apply `Os.chmod(dir, 0700)` top-down on directories before listing/deleting children (handles `0555` unpacked trees), and unlink via `Os.remove()`.

## 3. Fail-Fast APK Build & Release Verification
- Never treat exit code `0` from `build.sh` or GitHub Actions as sufficient proof of a valid release:
  - `modules/builder/05_stage_assets.py` must parse `--arch` explicitly without clobbering `staging_dir`.
  - `modules/builder/06_package.sh` must fail fast if `assets/{runtime,web,env}` are missing.
  - After every GitHub Release build, verify every published `.apk` asset is `> 100 MB` (catches silent empty-assets packaging), verify SHA-256 against `SHA256SUMS.txt`, and verify the APK v2/v3 signing cert matches the installed `com.agy` before running `pm install -r`.

## 4. Embedded IDE (`code-server` + Monaco) & Loopback Proxy Invariants
- `LoopbackSidecarProxy` must strip `Content-Length` (prevents truncating transparently gunzipped large bundles like `workbench.js`) and `X-Frame-Options` for proxied loopback responses.
- When installing or updating TUR `code-server` `.deb`s (`agy-code-server`), always sync matching-arch `.node` addons from `.pnpm` over stale top-level duplicates (`node-pty`, `@parcel/watcher`, `@vscode/spdlog`, `@vscode/sqlite3`, `@vscode/native-watchdog`) and verify `0 dlopen` / `0 console` errors.
- Keep `document.getElementById('ag-mb-pill') === null` (use `#ag-ide-edge-tab` and Settings → Android Tools; never re-add a floating Tools pill).

## 5. Mandatory Pre-Push Verification
- Run `bash web/build.sh` and `node web/tests/test_web_patches.mjs`.
- Run Python checks with `PYTHONDONTWRITEBYTECODE=1 python3 -B` and syntax-check `env/` scripts with `ast.parse` (never `py_compile`, which writes `__pycache__` and fails `test_env_sources_have_no_crlf_or_pycache`).
- Run `javac` across all `app/src/main/java` + generated `BuildConfig.java` / `R.java` against `tools/android.jar`.
- Keep `app/README.md`, `web/README.md`, and `env/README.md` synced with code changes.
