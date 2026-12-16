# Review Gate: app: PASS

`REVIEW-GATE PASS target=app d=ef614d03c01ecce6 files=684 at=2026-12-16T20:23:02.223Z by=android-fold8`

- Code reviewed: folder `.`, 684 file(s), fingerprint `ef614d03c01ecce6`, git x86_64-port@ddc32c5 at the time (the fingerprint, not the commit, says which code).
- Scope: what changed since the last passing review (`61933a7937b786bd`): 35 file(s), +16263 -17600 line(s), 520 function(s).
- Result: 0 blocking, 9 other, 6 already there before this change, 4 dismissed after verification, 0 waived by a person.
- A PASS means the checks below found nothing that blocks. It is not permission to go live; that is still the owner's call.

**What the change is meant to do:** Upgrade antigravity-android x86_64-port from v2.16.0-x86_64 (2.40.0) to v2.17.0-x86_64 (2.41.1-6030960702128128); fix F1 pinned SHA-256 tarball and fail-closed TLS cert in build-x86_64.yml, F2 stale 2.36.0 CORE_VERSION fallbacks, F3/F8 local sandboxAvailable:!1 keeping zKb intact, F4 deterministic CoreInstaller web marker, F6/F11/F12 Application anchor IDs, and F9/F10 call-bounded patch_main i18n lookup.

## Other findings (9)
These do not block. Fix them or leave them; they will not be raised again unless the code around them changes.

### F1  MINOR  workflow_dispatch CORE_VERSION_INPUT is not format-validated
- Where: `.github/workflows/build-x86_64.yml:327`
- Code: `export CORE_VERSION="${CORE_VERSION_INPUT:-$(grep '^CORE_VERSION=' config/app.env | cut -d= -f2)}"`
- What is wrong: Unlike CORE_URL_INPUT (line 92) and CORE_SHA256_INPUT (line 96), CORE_VERSION_INPUT is only checked with test -n at lines 210, 328, and 407 (identically in docs/ci/build-x86_64.yml). Line 329 echoes it unescaped to stdout (where GitHub Actions parses newline-delimited workflow commands), and modules/builder/01_gen_config.py:29 (java_string) escapes only backslash and double quote, not newlines or carriage returns.
- What happens: A repository collaborator triggers workflow_dispatch via API with a multiline core_version input (e.g. containing a newline followed by a ::error:: or ::add-matcher:: command). Line 329 injects that line onto stdout as a GitHub Actions workflow command, and 01_gen_config.py emits a broken BuildConfig.java string literal that fails javac only after the tarball, termux-glibc, and bootstrap downloads complete (note: requires write access; set-env/add-path are disabled).
- Fix: Validate CORE_VERSION (and CORE_VERSION_SMOKE) against ^[0-9A-Za-z][0-9A-Za-z._-]*$ in both .github/workflows/build-x86_64.yml and docs/ci/build-x86_64.yml (or once in the first step and share it via GITHUB_ENV after checking it contains no whitespace or newlines).
- Found by: reviewer (safety+resilience); verification: confirmed. Unlike CORE_URL (line 92) and CORE_SHA256 (line 96), which are validated with regexes, CORE_VERSION_INPUT is only checked with test -n on CORE_VERSION / CORE_VERSION_SMOKE at lines 210, 328, and 407 (and docs/ci/build-x86_64.yml is byte-for-byte identical). Line 329 echoes CORE_VERSION unescaped to…
- Key: `3120c8f02d5dec01`

### F2  MINOR  Stale web marker survives an aborted !upToDate re-extraction
- Where: `app/src/main/java/com/agy/runtime/CoreInstaller.java:53`
- Code: `if (!upToDate || !isWebExtracted(rm, webToken)) {`
- What is wrong: Unlike runtimeDir (wiped at line 34 before unpacking), CoreInstaller leaves an existing .web_installed marker on disk while AssetUnpacker.unpackTree runs. Now that isWebExtracted actually matches persisted tokens (instead of always failing on missing top-level main.js), a failed repair when !upToDate is true with an unchanged webToken leaves the marker matching.
- What happens: On an already-installed APK (same runtimeHash, APP_VERSION_CODE, and lastUpdateTime), a runtime file and a secondary web asset such as i18n/es.json or compiled_tailwind.css are missing while generated/main.js, i18n/en.json, and .web_installed remain. installCore restores runtime/ (writing .installed), enters the web branch because !upToDate is true, and then fails mid-unpack on ENOSPC or process kill before restoring the missing web file. On the next launch, upToDate is true and isWebExtracted returns true on the stale marker, permanently skipping the rest of the web repair until the next APK update.
- Fix: Delete new File(rm.getWebDir(), RuntimePaths.WEB_MARKER) before calling AssetUnpacker.unpackTree (and skip calling writeMarker when webToken.isEmpty() so a transient PackageManager error leaves no empty marker file behind).
- Found by: reviewer (safety+resilience); verification: confirmed. Unlike runtimeDir, which is removed via wipe(rm, runtimeDir) at line 34 before unpacking, the web branch (lines 53-62) neither wipes webDir nor deletes RuntimePaths.WEB_MARKER (.web_installed, RuntimePaths.java:25) before calling AssetUnpacker.unpackTree at line 55. AssetUnpacker.unpackTree/copyTre…
- Key: `2f37618965d0b047`

### F7  MINOR  _slice_enclosing_call ignores regex literals, comments, and template nesting
- Where: `web/patch_main.py:104`
- Code: `if ch in ("'", '"', "`"):`
- What is wrong: `_slice_enclosing_call` tracks only `'`, `"`, `` ` ``, and backslash escapes, so a quote or parenthesis inside a JS regex literal, a `//` or `/* */` comment, or a nested template-literal `${...}` expression corrupts paren depth tracking. Current `web/main.js` 2.41.1 has none of those inside `VPe`, so it is unaffected today.
- What happens: If an earlier `id:"theme"` call in a function with `;return` contains a regex literal such as `x.replace(/'/,"")`, `_slice_enclosing_call` enters single-quote mode and scans past the closing `)` into a following function `Other`, injecting `useState` in the first function and referencing `isDesktop`/`onDesktopToggle` inside `Other`; `node --check` passes and calling `Other` throws `ReferenceError: isDesktop is not defined` (reproduced locally).
- Fix: Skip `//` and `/* */` comments, track `${...}` brace nesting inside template literals, track regex literals (including `[...]` character classes) after expression-starting tokens, and return an empty string if `quote is not None` when `limit` is reached.
- Found by: reviewer (logic+contracts+safety+resilience); verification: confirmed. _slice_enclosing_call (web/patch_main.py:87-113, called at line 291 with max_len=600) tracks only single quotes, double quotes, backticks, and backslash escapes, ignoring JS regex literals, // and /* */ comments, and nested template-literal ${...} expressions. Current web/main.js 2.41.1 is unaffect…
- Key: `1a9c0b4cd5e8d864`

### F8  MINOR  sandboxAvailable property rewrite lacks trailing word boundary
- Where: `web/patch_main.py:131`
- Code: `r"sandboxAvailable:(" + IDENT_RE + r"\.sandboxAvailable)(?!===!0\b)",`
- What is wrong: Unlike the local-config rewrite at line 126 (which ends with `\b`), line 131 has no word boundary or identifier-character guard after `\.sandboxAvailable`. Any source property whose name starts with `sandboxAvailable` is split into invalid JavaScript (`===!0<suffix>`).
- What happens: If an upstream bundle emits an expression like `{sandboxAvailable:b.sandboxAvailableReason}`, line 131 rewrites it to `{sandboxAvailable:b.sandboxAvailable===!0Reason}`. `_write_verified` then fails `node --check` and leaves the entire `main.js` unpatched (dropping `sandbox=off`, `i18nBase=root`, responsive sidebar, and Desktop Mode) while `patch_main` still returns `True` (exit code 0).
- Fix: Add a trailing boundary after `\.sandboxAvailable` inside line 131, e.g. `r"sandboxAvailable:(" + IDENT_RE + r"\.sandboxAvailable)(?![A-Za-z0-9_$])(?!===!0\b)"`.
- Found by: reviewer (logic+contracts+safety+resilience); verification: confirmed. Unlike line 126 (which ends with '\.sandboxAvailable\b'), line 131 lacks a trailing word boundary or identifier-character guard after '\.sandboxAvailable'. Current web/main.js 2.41.1 has no other identifier starting with sandboxAvailable (only 'sandboxAvailable' itself appears), so it is unaffected…
- Key: `b2261f1f6807b8df`

### F9  MINOR  Unanchored id_pattern.search skips id:"theme" calls within 120 chars of an earlier match
- Where: `web/patch_main.py:286`
- Code: `id_match = id_pattern.search(id_win)`
- What is wrong: `id_win` slices `content[max(0, id_pos - 120) : id_pos + len(id_marker)]`, but `id_pattern` (line 277) is not anchored to the end of `id_win` with `$`. Because `re.search` returns the leftmost match in `id_win`, an earlier rejected `createElement(..., {title:X, id:"theme"})` inside the 120-character lookback is re-matched on the next iteration instead of the candidate at `id_pos`.
- What happens: If a bundle contains a non-matching `H.createElement(dU,{title:X,id:"theme"},null)` (or an arrow component without `;return`) within 120 characters before the real Appearance component, `patch_main` skips the real component and exits with `hook=False, theme=False`, omitting the Desktop Mode toggle from Appearance (reproduced locally with `python3 -B web/patch_main.py`; separating the two by 100+ extra bytes succeeds).
- Fix: Anchor `id_pattern` at line 277 to the end of `id_win` with `$` (or `\Z`), e.g. `r'),id:"theme"\}$'`, so each iteration matches only the marker ending at `id_pos + len(id_marker)`.
- Found by: reviewer (logic+contracts); verification: confirmed. Confirmed in web/patch_main.py:276-289. id_pattern (lines 276-278) is not anchored with $ to the end of id_win (content[max(0, id_pos - 120) : id_pos + len(id_marker)], lines 284-285), and line 286 uses id_pattern.search(id_win), which returns the leftmost match. When an earlier rejected createElem…
- Key: `03ea1c5b78ed443b`

### F10  MINOR  i18n Theme match ignores call-argument position and syntax rollback discards structural fixes
- Where: `web/patch_main.py:303`
- Code: `cand_theme = i18n_theme_pattern.search(window_text)`
- What is wrong: i18n_theme_pattern accepts any `createElement(Comp,{label:id,...,onSelect:id})` inside the enclosing `id:"theme"` call without verifying it is a direct child argument rather than a property value (e.g. `{dropdown:H.createElement(...)}`). When appending `,H.createElement(cU,...)` produces invalid JS, `_write_verified(file_path, patched)` at line 429 leaves the original unpatched file on disk without falling back to the valid `content` structural fixes, and `patch_main` still returns True (exit 0).
- What happens: If a future upstream `id:"theme"` component renders `H.createElement(Box,{dropdown:H.createElement(EBc,{label:S,onSelect:m})})` (not present in current 2.41.1 web/main.js), appending `,H.createElement(cU,...)` yields a SyntaxError; `patch_main.py` aborts the write and exits 0, so `web/build.sh` line 164 and `node --check` line 187 both succeed while shipping `main.js` without `sandboxAvailable:!1` or the `/generated` i18n prefix strip.
- Fix: Require `cand_theme` to sit at a JSX child-argument boundary (e.g. preceded by `,` or `&&` and followed by `,` or `)` without an enclosing `{prop:...}`), and when `_write_verified(file_path, patched)` returns False on line 429, fall back to `_write_verified(file_path, content)` when `content != orig_content` (and return False if even the structural-only write fails verification).
- Found by: reviewer (safety+resilience); verification: confirmed. Confirmed in web/patch_main.py:291-303 and 429-436. _slice_enclosing_call (lines 87-113) returns the interior of the enclosing id:"theme" call (up to 600 chars) without tracking object-literal nesting or argument position, and i18n_theme_pattern.search(window_text) (line 303) matches a createElemen…
- Key: `81362eb583e5fdca`

### F11  MINOR  #autoCheckForUpdates anchor is queried inside .agy-card but rendered without one
- Where: `web/src/patches/mobile_bridge/controls.js:532`
- Code: `+ '#runInBackground, #autoCheckForUpdates'`
- What is wrong: `findSettingsInjectionHost` iterates over `.agy-card` elements (line 510) and calls `card.querySelector(...)` (lines 529-533). In `web/main.js:13906` (`HDc`), the `App` screen's `advanced:!0` section containing `AUTO_CHECK_FOR_UPDATES` (`web/main.js:10366`) supplies a custom `renderSection` for `m.title===void 0&&m.id===void 0` that bypasses `dU` and `bU` (`.agy-card`) and renders `AU` (`<div id="autoCheckForUpdates">`, `web/main.js:13826`) -> `HBc` -> `uBc` -> `cU` directly inside `IU` with no `.agy-card` ancestor, so `#autoCheckForUpdates` can never match there.
- What happens: On a localized Application settings screen where `#keepComputerAwake`, `#runInBackground`, `#remote-control`, `#app-notification-settings`, and `#app-version` are all absent/gated off and only the expanded Advanced `#autoCheckForUpdates` row is rendered, `findSettingsInjectionHost` returns `null` and the Android Tools section is not injected.
- Fix: Check `doc.getElementById('autoCheckForUpdates')` as a fallback outside the `.agy-card` loop (walking up to its enclosing section/screen container outside `doc.body`/`doc.documentElement`), or remove `#autoCheckForUpdates` from the `.agy-card`-scoped `card.querySelector` string and rebuild `web/generated/patches/mobile_bridge.js`.
- Found by: reviewer (logic+contracts); verification: confirmed. Confirmed against web/src/patches/mobile_bridge/controls.js:510,528-533 and web/main.js. findSettingsInjectionHost iterates doc.querySelectorAll('.agy-card') and checks card.querySelector(...) including #autoCheckForUpdates (line 532). In web/main.js, jj.AUTO_CHECK_FOR_UPDATES is 'autoCheckForUpdat…
- Key: `6809b5e2503c04a9`

### F12  MINOR  Test writes predictable Date.now() file in os.tmpdir() before vm.runInNewContext
- Where: `web/tests/test_web_patches.mjs:787`
- Code: `const tmpFile = path.join(os.tmpdir(), `agy-i18n-main-${Date.now()}.js`);`
- What is wrong: Test 6 mirrors line 718 by creating a predictable millisecond-timestamped file directly in `os.tmpdir()` without `fs.mkdtempSync`, `process.pid`, or exclusive creation, then executes the file's contents after reading it back with `vm.runInNewContext(patchedOnce, sandbox)` (line 822).
- What happens: Two test runs launched in the same millisecond overwrite or unlink each other's `tmpFile`, causing intermittent race failures; on a shared multi-user tmp directory without symlink/sticky protections, another local user could also race or replace the predictable file between write and `vm.runInNewContext`.
- Fix: Create a unique private directory with `const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-i18n-main-')); const tmpFile = path.join(tmpDir, 'main.js');` and remove `tmpDir` recursively in `finally`.
- Found by: reviewer (safety+resilience); verification: confirmed. Confirmed in web/tests/test_web_patches.mjs:787, 806, 809-810, 822, and 857. Test 6 mirrors line 718 by constructing path.join(os.tmpdir(), `agy-i18n-main-${Date.now()}.js`) without fs.mkdtempSync, process.pid, random entropy, or exclusive creation (line 806 calls fs.writeFileSync(tmpFile, sampleSr…
- Key: `fe581df9f77e90bc`

### F13  NOTE  #autoCheckForUpdates anchor is never wrapped in .agy-card
- Where: `web/generated/patches/mobile_bridge.js:3629`
- Code: `+ '#runInBackground, #autoCheckForUpdates'`
- What is wrong: `findSettingsInjectionHost()` only calls `card.querySelector(...)` on `.agy-card` elements (line 3607), but in 2.41.1 `HDc` (`web/generated/main.js:13906`) renders the untitled `advanced: !0` `App` section containing `autoCheckForUpdates` (`q7b`, line 10366) via a custom `renderSection` returning a `Fragment` of `AU` rows with no `bU` (`.agy-card`) wrapper. Today this is masked because `#keepComputerAwake` and `#runInBackground` are inside `bU` and share the same `d$` visibility gate (line 28711).
- What happens: If `#keepComputerAwake` and `#runInBackground` (plus `#remote-control`, `#app-notification-settings`, and `#app-version`) are ever hidden on the localized App settings screen leaving only the expanded advanced `#autoCheckForUpdates` toggle, `#autoCheckForUpdates` will not match inside the `.agy-card` loop and Android Tools will not be injected.
- Fix: Remove `#autoCheckForUpdates` from the `.agy-card` descendant selector in `web/src/patches/mobile_bridge/controls.js` (and rebuild `web/generated/patches/mobile_bridge.js`), or also handle `#autoCheckForUpdates` outside `.agy-card` if it is meant to serve as a standalone anchor.
- Found by: reviewer (logic+contracts); verification: unverified
- Key: `07dbb1302d02940d`

## Already there before this change (6)
- blocker `web/src/core/namespace.js:14` This file does not parse
- blocker `web/src/patches/mobile_bridge/config.js:10` This file does not parse
- blocker `web/src/patches/startup_ready/signal.js:9` This file does not parse
- blocker `web/src/patches/theme_sync/config.js:7` This file does not parse
- blocker `web/src/patches/touch_model_menu/config.js:9` This file does not parse
- blocker `web/src/patches/web_optimizations/public-api.js:6` This file does not parse

## Dismissed after verification (4)
- `web/page_agent_bundle.js:8` formSchema aria-labelledby filter skips direct iframe/frame targets. Why not: Unreachable in antigravity-android. web/page_agent_bundle.js is a vendored upstream 2.41.1 Electron bundle loaded only through Pic (web/main.js:11592) -> Ric (11596) from Pkc (11732) and hlc.invoke (11809), both routing through glc.evalIso…
- `web/page_agent_bundle.js:13` Unguarded CSS.escape runs even when form id is empty in Hb. Why not: Prevented in both antigravity-android and the upstream Electron host. On Android, web/page_agent_bundle.js is unreachable because Ekc (web/main.js:11724) returns false (no builtinBrowserHost, electronNative, or electronAPI in app/ or web/s…
- `web/page_facade_bundle.js:30` host.formFillState drops partial_autosave updates when appliedCount is 0. Why not: Unreachable in antigravity-android. web/page_facade_bundle.js is loaded only via Bic (web/main.js:11505) -> Iic (11579) -> Lic (11581) -> Nic (11582) -> Ppc.executeScript (12598, called by zpc at 12289 when action === 'script' and isScript…
- `web/page_facade_bundle.js:173` Post-pass formSchema failure is collapsed to null and marks uploaded files as value_differed. Why not: Unreachable in antigravity-android by the same Electron isolated-world guard as F5. page.fillForm() resides in the vendored upstream web/page_facade_bundle.js (loaded only via Bic/Iic/Lic/Nic at web/main.js:11505-11582 -> Ppc.executeScript…

## What was and was not checked
- Parsed and graphed: 160 JavaScript/HTML file(s). checked with Python 3.14.10.
- 197 file(s) in languages this tool cannot parse (TypeScript, shell, others) got text checks and reviewer eyes only.
- Did not parse cleanly: web/src/core/namespace.js, web/src/patches/mobile_bridge/config.js, web/src/patches/startup_ready/signal.js, web/src/patches/theme_sync/config.js, web/src/patches/touch_model_menu/config.js, web/src/patches/web_optimizations/public-api.js.
- Too big to analyse: web/generated/main.js, web/main.js.
- Other tools run: forge-check, ruff, shellcheck, bash -n.
- Other tools NOT run: epic-check (not installed here).
- Not checked by anything here: whether the app works when it runs. Run the project's own tests and a live check as well.

## How this review was done
- Depth: standard. Run `de4363f83c`.
- logic+contracts-1: written by unknown (hook did not record it); self-check pass; 1 finding(s); 1 attempt(s).
- safety+resilience-1: written by unknown (hook did not record it); self-check pass; 2 finding(s); 1 attempt(s).
- logic+contracts-2: written by unknown (hook did not record it); self-check pass; 1 finding(s); 1 attempt(s).
- safety+resilience-2: written by unknown (hook did not record it); self-check pass; 2 finding(s); 1 attempt(s).
- logic+contracts-3: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- safety+resilience-3: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- logic+contracts-4: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- safety+resilience-4: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- logic+contracts-5: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- safety+resilience-5: written by unknown (hook did not record it); self-check pass; 2 finding(s); 1 attempt(s).
- logic+contracts-6: written by unknown (hook did not record it); self-check pass; 4 finding(s); 1 attempt(s).
- safety+resilience-6: written by unknown (hook did not record it); self-check pass; 4 finding(s); 1 attempt(s).
- Verification: done, but the hook did not record who wrote the verdicts; 8 confirmed, 4 refuted, 0 uncertain.
