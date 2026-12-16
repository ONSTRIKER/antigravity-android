# Review Gate: app: PASS

`REVIEW-GATE PASS target=app d=6caf8391a5bd94b9 files=676 at=2026-12-16T12:45:32.354Z by=android-fold8`

- Code reviewed: folder `.`, 676 file(s), fingerprint `6caf8391a5bd94b9`, git main@94d1d54 at the time (the fingerprint, not the commit, says which code).
- Scope: what changed since the last passing review (`54b138d87614fea4`): 39 file(s), +16071 -17583 line(s), 521 function(s).
- Result: 0 blocking, 7 other, 6 already there before this change, 1 dismissed after verification, 0 waived by a person.
- A PASS means the checks below found nothing that blocks. It is not permission to go live; that is still the owner's call.

**What the change is meant to do:** Upgrade antigravity-android main arm64 from v2.16.0 (2.40.0) to v2.17.0 (2.41.1-6030960702128128); fix F1/F8 localized Settings Android Tools anchors, F9 localized voice reconnect anchor, F2 preset-only sandbox rewrite, F5-F7 exact-offset patch_main splicing, and F10 CoreInstaller isWebExtracted check.

## Other findings (7)
These do not block. Fix them or leave them; they will not be raised again unless the code around them changes.

### F1  MINOR  Application settings anchor #remote-control is absent by default and when signed out
- Where: `web/src/patches/mobile_bridge/controls.js:528`
- Code: `|| section.id === 'remote-control'))`
- What is wrong: On the 2.41.1 Application (App) screen (HDc), #remote-control is the only added DOM anchor, yet its component (ECc) returns null unless the user is signed in, REMOTE_CONTROL_ENABLED is visible, and remoteControl.available is true (which defaults to false unless the remote-control-setting-enabled custom flag is set). The other App screen .agy-card containers (BU, $Bc, ZBc) have no section id, and aU places the localized Application heading outside screen (section.parentNode), so neither isSettingsAnchor nor the English text fallback matches.
- What happens: On a narrow/mobile screen (where nOc mounts only HDc for the App tab), a user using a non-English locale (or even English) opens Settings -> Application while signed out or without remote-control-setting-enabled. findSettingsInjectionHost() returns null and Android Tools is not injected; test 7b in web/tests/test_web_patches.mjs:877-888 misses this because it mounts a synthetic #remote-control card.
- Fix: Also match the always-rendered Application card descendant IDs in card.querySelector (for example `#keepComputerAwake, #runInBackground, #autoCheckForUpdates, #app-notification-settings, #app-version`), rebuild web/generated/patches/mobile_bridge.js, and add a test covering an Application screen without #remote-control.
- Found by: reviewer (logic+contracts+safety+resilience); verification: confirmed. In web/generated/main.js:13905-13906, HDc wraps BU({screen:"App"}), ECc, GDc (pDc), $Bc, PCc, and ZBc inside aU. ECc (lines 13889-13890) returns null unless REMOTE_CONTROL_ENABLED is visible, bCc({includeAdminDisabled:!0}) is true (line 13856), and auth state is "signedIn"; remoteControl.available …
- Key: `d0b571e0507d439e`

### F2  MINOR  voice-mic-warning-reconnect testid targets mic reopen and self-retriggers bursts
- Where: `web/generated/patches/mobile_bridge.js:1214`
- Code: `var byTestId = doc.querySelector('[data-testid="voice-mic-warning-reconnect"]');`
- What is wrong: In web/generated/main.js:20449, voice-mic-warning-reconnect invokes S0d(c) -> ez.reconnect(c) (lines 20439, 4765-4769), which tears down and re-acquires the local getUserMedia stream rather than reconnecting /voice/ws; upstream Z0d already calls U0d(c, a) once automatically on silence (line 20445) and hides the banner when link !== undefined (line 20443), whereas WebSocket closes mount voice-try-again or voice-reload (lines 4839, 20475). When maybeTriggerVoiceReconnect clicks this button (line 1251), showBridgeToast (line 1249, 3246-3248) mutates document.body, which re-fires the MutationObserver (lines 1261-1268) because own-bridge elements are not filtered out.
- What happens: During an active voice call on any locale, if the microphone stays silent past upstream's auto-reopen or the user opens the 'Switch mic' popover (Q = (N || x) && !b at line 20446), mobile_bridge.js clicks voice-mic-warning-reconnect 3 times back-to-back (~4.5 s, hitting the 3/60 s cap), repeatedly restarting getUserMedia while flashing 'Reconnecting voice stream…'. Conversely, when /voice/ws actually closes with a retryable error, the banner is gone and voice-try-again is ignored.
- Fix: In web/src/patches/mobile_bridge/voice.js (then rebuild via bash web/build.sh), ignore mutations caused by own-bridge nodes (such as #ag-mb-toast) in installVoiceAutoReconnectObserver, gate voice-mic-warning-reconnect so it does not fire while the mic-switcher menu is open or repeat immediately over upstream's automatic U0d retry, and explicitly target [data-testid="voice-try-again"] if automatic recovery after a retryable /voice/ws close is intended.
- Found by: reviewer (safety+resilience); verification: confirmed. findVoiceReconnectButton() at web/generated/patches/mobile_bridge.js:1214 (built from web/src/patches/mobile_bridge/voice.js:344 via web/src.manifest) targets [data-testid="voice-mic-warning-reconnect"] across all locales (previously only the English /\breconnect\b/i fallback at line 1225 matched e…
- Key: `21fe3f7dce2f906a`

### F3  MINOR  Dead general-interface-layout anchor never matches any .agy-card
- Where: `web/generated/patches/mobile_bridge.js:3624`
- Code: `|| section.id === 'general-interface-layout'`
- What is wrong: findSettingsInjectionHost() iterates only over `doc.querySelectorAll('.agy-card')` (line 3607) and inspects `card.parentNode.id` (line 3617). In web/generated/main.js (lines 14666 and 14558-14561), the `dU` section with `id="general-interface-layout"` wraps `rMc`, which renders a `grid grid-cols-2 gap-3` radio group (`mIc`/`sIc`) and never renders `bU` or any `.agy-card` element, so this branch can never execute.
- What happens: A user opens Settings -> General (with the Interface Layout section rendered) on a non-English locale expecting Android Tools to attach via the `#general-interface-layout` anchor. `findSettingsInjectionHost()` never visits that section because it contains no `.agy-card` descendant, so it skips the anchor and returns null.
- Fix: In web/src/patches/mobile_bridge/controls.js (around line 527), either remove the dead `section.id === 'general-interface-layout'` check (and update the release notes if General injection is not intended) or match `#general-interface-layout` directly via `doc.getElementById('general-interface-layout')` (or anchor on a section inside General that actually wraps `bU`/`.agy-card`), then rebuild with `bash web/build.sh`.
- Found by: reviewer (logic+contracts+safety+resilience); verification: confirmed. findSettingsInjectionHost() at web/generated/patches/mobile_bridge.js:3607, 3617, and 3624 (generated from web/src/patches/mobile_bridge/controls.js:527; duplicate of F8) iterates only doc.querySelectorAll('.agy-card') and inspects card.parentNode.id. In web/generated/main.js, id:"general-interface…
- Key: `c213507e21ba850f`

### F4  MINOR  Application settings anchor #remote-control is omitted when signed out or flag-disabled
- Where: `web/generated/patches/mobile_bridge.js:3625`
- Code: `|| section.id === 'remote-control'))`
- What is wrong: For the localized Application (`App`) settings screen (`HDc`, web/generated/main.js:13905), `section.id === 'remote-control'` is the only anchor checked. While `App` is visible on `Electron`, `Web.Desktop.RemoteControl`, and `Web.Mobile.RemoteControl` hosts (web/generated/main.js:28714), `ECc` (web/generated/main.js:13890) returns null unless `REMOTE_CONTROL_ENABLED` is visible, `remote-control-setting-enabled` is active (line 28813), and auth state is `'signedIn'`; the other rendered cards (`$Bc` with `#app-notification-settings`, `ZBc` with `#app-version`, and `BU({screen:'App'})`) have no `dU` id and are not matched.
- What happens: A user on a host where the Application screen is visible opens Settings -> Application in a non-English locale while signed out or without the `remote-control-setting-enabled` custom flag. `#remote-control` is absent from the DOM, the English text regex fallback fails on localized labels, and `findSettingsInjectionHost()` returns null so Android Tools is not injected there.
- Fix: In web/src/patches/mobile_bridge/controls.js (around line 529), also check `card.querySelector('#app-notification-settings, #app-version, #keepComputerAwake, #runInBackground, #autoCheckForUpdates')` (or limit the comment/tests to `#theme`/`#remote-control` if Application without Remote Control is intentionally excluded), then rebuild with `bash web/build.sh`.
- Found by: reviewer (logic+contracts); verification: confirmed. Generated-bundle copy (via web/build.sh and web/src.manifest) of web/src/patches/mobile_bridge/controls.js:528 (duplicate of F1). While the App screen is visible on Electron, Web.Desktop.RemoteControl, and Web.Mobile.RemoteControl hosts (web/generated/main.js:28714), HDc (line 13905) renders ECc, w…
- Key: `6285bd8173facad2`

### F6  MINOR  Unrelated literal Theme element skips i18n fallback and allows unbounded hook splicing
- Where: `web/patch_main.py:227`
- Code: `if not theme_match:`
- What is wrong: Committing to the first `{label:"Theme",...,onSelect:...}` match skips the `id:"theme"` fallback before checking whether an Appearance return anchor exists (line 291 also requires literal `title:"Appearance"`, rejecting a hybrid `title:R,id:"theme"` with `label:"Theme"`). When ret_pattern then fails, line 320 runs `hook_pattern.search(content, 0, theme_start)` with no lower bound, allowing hooks to be injected into an arbitrary earlier function.
- What happens: If a future bundle adds an unrelated `H.createElement(X,{label:"Theme",onSelect:fn})` earlier in main.js while Appearance uses i18n (`{title:R,id:"theme"}`), patch_main.py skips the `id:"theme"` branch and fails to inject Desktop Mode (or, if any earlier function in `content[0:theme_start]` matches `var a=b!==3,c=d!==2,e=f=>g=>{...};`, splices hooks into that unrelated function and `checked:isDesktop` into `X`, passing `node --check` and throwing ReferenceError). (Not triggered on the checked-in 2.41.1 web/main.js, which has zero `{label:"Theme"` occurrences.)
- Fix: Require a paired Appearance hook anchor before accepting the literal `{label:"Theme"` match (falling through to the `id:"theme"` loop if none is found), allow `IDENT_RE` when `id:"theme"` is present in line 291, and bound the line 320 fallback search to a local window inside the same function (stopping at a closing brace / function header).
- Found by: reviewer (logic+contracts); verification: confirmed. Verified in web/patch_main.py:205-227 and 274-325, and reproduced by invoking patch_main() on synthetic inputs. Committing to the first {label:"Theme",...,onSelect:...} sets theme_match with used_i18n_id=False, so `if not theme_match:` (line 227) skips the id:"theme" search loop before checking ret…
- Key: `8663a179e219b80d`

### F7  MINOR  i18n theme search window can cross function boundaries and breaks before hook check
- Where: `web/patch_main.py:246`
- Code: `window_text = content[abs_start : min(len(content), abs_end + 600)]`
- What is wrong: Unlike ret_pattern (which forbids ';'), window_text spans 600 characters past id:"theme" without stopping at a statement or function boundary, and line 267 breaks out of the id_pos loop before verifying ret_pattern matches at that candidate.
- What happens: If an upstream bundle has a `;return H.createElement(dU,{title:R,id:"theme"},...)` element without an onSelect selector followed within 600 characters by a separate function containing `H.createElement(EBc,{label:S,onSelect:m})`, patch_main.py injects `var [isDesktop,setIsDesktop]` into the first function and `checked:isDesktop,onCheckedChange:onDesktopToggle` into the second, passing `node --check` and throwing ReferenceError at runtime. Likewise, if an earlier `id:"theme"` wrapper lacks a preceding `;return` (e.g. `{return ...}`), the loop breaks at line 267 and skips the real Appearance component later in the bundle. (Not triggered on the checked-in 2.41.1 web/main.js, which has a single JSX id:"theme" match in VPe.)
- Fix: Validate the matching `;return` anchor inside the id_pos loop before accepting a candidate (continuing if it fails), and restrict window_text so i18n_theme_pattern cannot cross a ';' statement terminator (or search only within the balanced call expression of id_match).
- Found by: reviewer (logic+contracts); verification: confirmed. Verified in web/patch_main.py:246-267 and reproduced by invoking patch_main() on synthetic inputs. window_text spans 600 characters past abs_end without stopping at `;` or function boundaries, i18n_theme_pattern (lines 247-257) matches any cand_react.createElement(Comp,{label:Ident,...,onSelect:Ide…
- Key: `d80db61588fa17a7`

### F8  MINOR  general-interface-layout anchor can never match .agy-card in 2.41.1
- Where: `web/src/patches/mobile_bridge/controls.js:527`
- Code: `|| section.id === 'general-interface-layout'`
- What is wrong: findSettingsInjectionHost() iterates doc.querySelectorAll('.agy-card') and inspects section = card.parentNode. In 2.41.1 web/generated/main.js, id:"general-interface-layout" is rendered only by qNc (the General screen, also gated behind the disabled-by-default enable-project-4k flag) around rMc, which renders a Base UI radio group (mIc/sIc, className:"grid grid-cols-2 gap-3") without bU or any .agy-card element.
- What happens: A user opens Settings -> General even with enable-project-4k active; no .agy-card has parent #general-interface-layout, so this branch is unreachable and never injects Android Tools (note also that in the wide tabbed Settings view, General is mounted in DOM order before Appearance with display:none when inactive, so matching General without a visibility check would attach #ag-mb-settings-section inside the hidden tab).
- Fix: Remove the unreachable `section.id === 'general-interface-layout'` check (and rebuild web/generated/patches/mobile_bridge.js), or if General screen injection is desired, match a real visible .agy-card anchor on the active pane.
- Found by: reviewer (logic+contracts); verification: confirmed. findSettingsInjectionHost() at web/src/patches/mobile_bridge/controls.js:510, 520, and 527 (source of generated F3 at web/generated/patches/mobile_bridge.js:3624) queries only doc.querySelectorAll('.agy-card') and checks card.parentNode.id === 'general-interface-layout'. In web/generated/main.js, i…
- Key: `390b02cd75554d12`

## Already there before this change (6)
- blocker `web/src/core/namespace.js:14` This file does not parse
- blocker `web/src/patches/mobile_bridge/config.js:10` This file does not parse
- blocker `web/src/patches/startup_ready/signal.js:9` This file does not parse
- blocker `web/src/patches/theme_sync/config.js:7` This file does not parse
- blocker `web/src/patches/touch_model_menu/config.js:9` This file does not parse
- blocker `web/src/patches/web_optimizations/public-api.js:6` This file does not parse

## Dismissed after verification (1)
- `web/page_agent_bundle.js:13` Unguarded CSS.escape call in new formSchema helper Hb throws if missing. Why not: Although the newly added Hb helper in the vendored upstream bundle web/page_agent_bundle.js:13 really omits the typeof CSS!=="undefined"&&typeof CSS.escape==="function" guard used at lines 29, 122, and 199-200 and evaluates CSS.escape(X) b…

## What was and was not checked
- Parsed and graphed: 160 JavaScript/HTML file(s). checked with Python 3.14.10.
- 195 file(s) in languages this tool cannot parse (TypeScript, shell, others) got text checks and reviewer eyes only.
- Did not parse cleanly: web/src/core/namespace.js, web/src/patches/mobile_bridge/config.js, web/src/patches/startup_ready/signal.js, web/src/patches/theme_sync/config.js, web/src/patches/touch_model_menu/config.js, web/src/patches/web_optimizations/public-api.js.
- Too big to analyse: web/generated/main.js, web/main.js.
- Other tools run: forge-check, ruff, shellcheck, bash -n.
- Other tools NOT run: epic-check (not installed here).
- Not checked by anything here: whether the app works when it runs. Run the project's own tests and a live check as well.

## How this review was done
- Depth: standard. Run `a89bf26481`.
- logic+contracts-1: written by unknown (hook did not record it); self-check pass; 2 finding(s); 1 attempt(s).
- safety+resilience-1: written by unknown (hook did not record it); self-check pass; 2 finding(s); 1 attempt(s).
- logic+contracts-2: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- safety+resilience-2: written by unknown (hook did not record it); self-check pass; 1 finding(s); 1 attempt(s).
- logic+contracts-3: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- safety+resilience-3: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- logic+contracts-4: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- safety+resilience-4: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- logic+contracts-5: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- safety+resilience-5: written by unknown (hook did not record it); self-check pass; 0 finding(s); 1 attempt(s).
- logic+contracts-6: written by unknown (hook did not record it); self-check pass; 4 finding(s); 1 attempt(s).
- safety+resilience-6: written by unknown (hook did not record it); self-check pass; 1 finding(s); 1 attempt(s).
- Verification: done, but the hook did not record who wrote the verdicts; 7 confirmed, 1 refuted, 0 uncertain.
