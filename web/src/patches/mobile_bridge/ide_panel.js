/**
 * patches/mobile_bridge/ide_panel.js - Dual-Mode Antigravity Embedded IDE host.
 *
 * Supports two seamlessly integrated IDE engines inside a resizable right-docked
 * split-pane (wide screens >=860px: unfolded Fold 8 & 15" Googlebook) or full-screen
 * drawer (<860px):
 *   1. Full VS Code (code-server) — native Android Bionic loopback server (127.0.0.1:18080)
 *      with real VS Code workbench, OpenVSX extensions, full LSPs, integrated bash terminal
 *      (node-pty), real Git, debugging, and 1-tap native install/start/stop lifecycle.
 *   2. Offline Monaco — instant zero-RAM lightweight editor (./ide/index.html) with
 *      70+ languages, Git diff, search, and direct "Ask Agent" (Ctrl+L) chat injection.
 *
 * Mounts only a sleek low-profile right-edge "IDE" rail tab (zero floating pill clutter),
 * supports Ctrl+Shift+E / Alt+I shortcuts, and integrates into Settings -> Android Tools.
 */
var ideStylesInjected = false;
var ideMessageHooked = false;
var ideSplitPercent = 56;
var ideHostReqSeq = 0;
var ideCodeServerState = {
  installed: false,
  running: false,
  installing: false,
  starting: false,
  port: 18080,
  url: '',
  version: '',
  memoryKb: 0,
  stage: '',
  percent: 0,
  error: ''
};
var ideWorkspaces = [];
var ideSelectedWorkspace = '';
var idePollTimer = 0;

function ensureIdeHostBridgeHook() {
  if (!global.__agIdePending) {
    global.__agIdePending = {};
  }
  if (typeof global.__agIdeResolve !== 'function') {
    global.__agIdeResolve = function (reqId, responseJsonStr) {
      var pending = global.__agIdePending;
      if (!pending || !pending[reqId]) return;
      var entry = pending[reqId];
      delete pending[reqId];
      clearTimeout(entry.timer);
      try {
        entry.resolve(typeof responseJsonStr === 'string' ? JSON.parse(responseJsonStr) : responseJsonStr);
      } catch (_) {
        entry.resolve({ ok: false, error: 'invalid json response' });
      }
    };
  }
}

function ideHostCall(action, payload, timeoutMs) {
  var body = {};
  if (payload && typeof payload === 'object') {
    var keys = Object.keys(payload);
    for (var i = 0; i < keys.length; i++) body[keys[i]] = payload[keys[i]];
  }
  body.action = action;

  var android = getAndroid();
  var tok = getNativeToken();
  if (android && typeof android.ideInvoke === 'function' && tok) {
    ensureIdeHostBridgeHook();
    return new Promise(function (resolve) {
      var id = 'host_ide_' + (++ideHostReqSeq) + '_' + Date.now();
      var timer = setTimeout(function () {
        if (global.__agIdePending && global.__agIdePending[id]) {
          delete global.__agIdePending[id];
          resolve({ ok: false, error: 'IDE bridge request timed out' });
        }
      }, timeoutMs || 40000);
      global.__agIdePending[id] = { resolve: resolve, timer: timer };
      try {
        var accepted = android.ideInvoke(tok, id, action, JSON.stringify(body));
        if (accepted === false) {
          delete global.__agIdePending[id];
          clearTimeout(timer);
          resolve({ ok: false, error: 'Native IDE bridge rejected request' });
        }
      } catch (e) {
        delete global.__agIdePending[id];
        clearTimeout(timer);
        resolve({ ok: false, error: String(e && e.message ? e.message : e) });
      }
    });
  }
  return Promise.resolve({ ok: false, error: 'Native IDE bridge unavailable', unavailable: true });
}

function ensureIdePanelStyles() {
  if (!doc || ideStylesInjected || doc.getElementById('ag-ide-host-styles')) {
    ideStylesInjected = true;
    return;
  }
  ideStylesInjected = true;
  var style = doc.createElement('style');
  style.id = 'ag-ide-host-styles';
  style.textContent = [
    '#ag-ide-edge-tab {',
    '  position: fixed; right: 0; top: 50%; transform: translateY(-50%);',
    '  z-index: 2147482900; width: 22px; height: 64px; padding: 0;',
    '  border: 1px solid rgba(148,163,184,0.28); border-right: 0;',
    '  border-radius: 8px 0 0 8px; cursor: pointer;',
    '  background: rgba(15,23,42,0.82); color: #38bdf8;',
    '  font: 700 10px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;',
    '  letter-spacing: 0.08em; writing-mode: vertical-rl; text-orientation: mixed;',
    '  display: flex; align-items: center; justify-content: center;',
    '  opacity: 0.76; transition: opacity 0.15s ease, width 0.15s ease;',
    '}',
    '#ag-ide-edge-tab:hover { opacity: 1; width: 26px; }',
    'html.light #ag-ide-edge-tab {',
    '  background: rgba(248,250,252,0.94); color: #0284c7; border-color: rgba(15,23,42,0.18);',
    '}',
    '#ag-ide-pane {',
    '  position: fixed; top: 0; right: 0; bottom: 0; z-index: 2147482950;',
    '  display: none; flex-direction: row;',
    '  background: #141820; color: #e2e8f0; border-left: 1px solid rgba(148,163,184,0.24);',
    '  box-shadow: -10px 0 32px rgba(0,0,0,0.46);',
    '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
    '}',
    'html.light #ag-ide-pane { background: #f8fafc; color: #0f172a; border-left-color: rgba(15,23,42,0.14); }',
    '#ag-ide-pane.ag-ide-open { display: flex; }',
    '#ag-ide-splitter {',
    '  width: 6px; flex: 0 0 6px; cursor: col-resize;',
    '  background: transparent; transition: background 0.15s ease;',
    '}',
    '#ag-ide-splitter:hover, #ag-ide-splitter.dragging { background: #38bdf8; }',
    '#ag-ide-shell { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; height: 100%; }',
    '#ag-ide-topbar {',
    '  height: 36px; flex: 0 0 36px; display: flex; align-items: center; justify-content: space-between;',
    '  gap: 6px; padding: 0 8px; border-bottom: 1px solid rgba(148,163,184,0.18);',
    '  background: #11161f; font-size: 12px;',
    '}',
    'html.light #ag-ide-topbar { background: #eef2f6; border-bottom-color: rgba(15,23,42,0.12); }',
    '.ag-ide-bar-group { display: flex; align-items: center; gap: 6px; min-width: 0; }',
    '.ag-ide-seg {',
    '  display: inline-flex; border-radius: 7px; padding: 2px;',
    '  background: rgba(148,163,184,0.14); border: 1px solid rgba(148,163,184,0.2);',
    '}',
    '.ag-ide-seg-btn {',
    '  border: 0; border-radius: 5px; padding: 3px 9px; cursor: pointer;',
    '  background: transparent; color: inherit; font-size: 11px; font-weight: 600; opacity: 0.78;',
    '}',
    '.ag-ide-seg-btn.active { background: #0284c7; color: #ffffff; opacity: 1; }',
    '#ag-ide-ws-select {',
    '  max-width: 170px; height: 24px; border-radius: 6px; padding: 0 6px;',
    '  border: 1px solid rgba(148,163,184,0.26); background: rgba(148,163,184,0.1);',
    '  color: inherit; font-size: 11px; outline: none;',
    '}',
    '#ag-ide-cs-status {',
    '  font: 600 10px/1 monospace; opacity: 0.78; white-space: nowrap;',
    '  overflow: hidden; text-overflow: ellipsis; max-width: 130px;',
    '}',
    '.ag-ide-icon-btn {',
    '  height: 24px; padding: 0 7px; border-radius: 6px; cursor: pointer;',
    '  border: 1px solid rgba(148,163,184,0.24); background: rgba(148,163,184,0.1);',
    '  color: inherit; font-size: 11px; font-weight: 600; white-space: nowrap;',
    '}',
    '.ag-ide-icon-btn:hover { background: rgba(56,189,248,0.2); border-color: rgba(56,189,248,0.5); }',
    '#ag-ide-body { flex: 1 1 auto; min-height: 0; position: relative; display: flex; }',
    '#ag-ide-vscode-wrap, #ag-ide-monaco-wrap {',
    '  position: absolute; inset: 0; display: flex; flex-direction: column;',
    '}',
    '#ag-ide-vscode-frame, #ag-ide-frame {',
    '  flex: 1 1 auto; width: 100%; height: 100%; border: 0; background: transparent;',
    '}',
    '#ag-ide-vscode-overlay {',
    '  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;',
    '  padding: 20px; background: #141820; z-index: 5;',
    '}',
    'html.light #ag-ide-vscode-overlay { background: #f8fafc; }',
    '.ag-ide-card {',
    '  width: min(400px, 100%); border-radius: 14px; padding: 20px;',
    '  border: 1px solid rgba(148,163,184,0.24); background: rgba(30,41,59,0.55);',
    '  display: flex; flex-direction: column; gap: 12px;',
    '}',
    'html.light .ag-ide-card { background: #ffffff; border-color: rgba(15,23,42,0.14); }',
    '.ag-ide-card-title { font-size: 15px; font-weight: 700; }',
    '.ag-ide-card-sub { font-size: 12px; line-height: 1.45; opacity: 0.82; }',
    '.ag-ide-progress-track {',
    '  width: 100%; height: 7px; border-radius: 999px; overflow: hidden;',
    '  background: rgba(148,163,184,0.22); display: none;',
    '}',
    '.ag-ide-progress-fill {',
    '  height: 100%; width: 0%; background: #38bdf8; transition: width 0.25s ease;',
    '}',
    '.ag-ide-card-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }',
    '.ag-ide-btn-primary {',
    '  height: 34px; padding: 0 14px; border-radius: 8px; border: 0; cursor: pointer;',
    '  background: #38bdf8; color: #082f49; font-weight: 700; font-size: 12px;',
    '}',
    'html.light .ag-ide-btn-primary { background: #0284c7; color: #ffffff; }',
    '.ag-ide-btn-ghost {',
    '  height: 34px; padding: 0 12px; border-radius: 8px; cursor: pointer;',
    '  border: 1px solid rgba(148,163,184,0.32); background: transparent;',
    '  color: inherit; font-weight: 600; font-size: 12px;',
    '}'
  ].join('\n');
  (doc.head || doc.documentElement).appendChild(style);
}

function getIdeTargetOrigin() {
  try {
    if (global.location && global.location.origin && global.location.origin !== 'null') {
      return global.location.origin;
    }
  } catch (_) {}
  return '*';
}

function isWideViewportForIdeSplit() {
  try {
    return (global.innerWidth || 0) >= 860;
  } catch (_) {
    return false;
  }
}

function getCurrentVisualTheme() {
  try {
    return (doc && doc.documentElement && doc.documentElement.classList.contains('light')) ? 'light' : 'dark';
  } catch (_) {
    return 'dark';
  }
}

function buildCodeServerUrl(port, folder) {
  var p = port || 18080;
  var base = 'http://127.0.0.1:' + p + '/';
  if (folder) {
    return base + '?folder=' + encodeURIComponent(folder);
  }
  return base;
}

function stopCodeServerPoll() {
  if (idePollTimer) {
    clearTimeout(idePollTimer);
    idePollTimer = 0;
  }
}

function renderIdeModeUi() {
  if (!doc) return;
  var mode = state.ideMode === 'monaco' ? 'monaco' : 'vscode';
  var vsBtn = doc.getElementById('ag-ide-mode-vscode');
  var moBtn = doc.getElementById('ag-ide-mode-monaco');
  var vsWrap = doc.getElementById('ag-ide-vscode-wrap');
  var moWrap = doc.getElementById('ag-ide-monaco-wrap');
  var wsSelect = doc.getElementById('ag-ide-ws-select');
  var popBtn = doc.getElementById('ag-ide-popout');
  var pwrBtn = doc.getElementById('ag-ide-cs-power');
  var statusEl = doc.getElementById('ag-ide-cs-status');

  if (vsBtn) {
    if (mode === 'vscode') vsBtn.classList.add('active');
    else vsBtn.classList.remove('active');
  }
  if (moBtn) {
    if (mode === 'monaco') moBtn.classList.add('active');
    else moBtn.classList.remove('active');
  }
  if (vsWrap) vsWrap.style.display = mode === 'vscode' ? 'flex' : 'none';
  if (moWrap) moWrap.style.display = mode === 'monaco' ? 'flex' : 'none';
  if (wsSelect) wsSelect.style.display = mode === 'vscode' ? 'inline-block' : 'none';
  if (popBtn) popBtn.style.display = (mode === 'vscode' && ideCodeServerState.running) ? 'inline-block' : 'none';
  if (pwrBtn) {
    pwrBtn.style.display = (mode === 'vscode' && ideCodeServerState.installed) ? 'inline-block' : 'none';
    pwrBtn.textContent = ideCodeServerState.running ? 'Stop' : 'Start';
    pwrBtn.setAttribute('title', ideCodeServerState.running
      ? 'Stop VS Code server to free RAM'
      : 'Start VS Code server');
  }
  if (statusEl) {
    if (mode === 'monaco') {
      statusEl.textContent = 'Offline Monaco';
    } else if (ideCodeServerState.installing) {
      statusEl.textContent = 'Installing ' + (ideCodeServerState.percent || 0) + '%';
    } else if (ideCodeServerState.starting) {
      statusEl.textContent = 'Starting...';
    } else if (ideCodeServerState.running) {
      var mb = ideCodeServerState.memoryKb ? Math.round(ideCodeServerState.memoryKb / 1024) + 'MB · ' : '';
      statusEl.textContent = mb + ':' + (ideCodeServerState.port || 18080);
    } else if (ideCodeServerState.installed) {
      statusEl.textContent = 'Stopped';
    } else {
      statusEl.textContent = 'Setup';
    }
  }

  var overlay = doc.getElementById('ag-ide-vscode-overlay');
  var title = doc.getElementById('ag-ide-card-title');
  var sub = doc.getElementById('ag-ide-card-sub');
  var progTrack = doc.getElementById('ag-ide-prog-track');
  var progFill = doc.getElementById('ag-ide-prog-fill');
  var primaryBtn = doc.getElementById('ag-ide-primary-action');

  if (!overlay) return;
  if (mode !== 'vscode' || (ideCodeServerState.running && !ideCodeServerState.starting && !ideCodeServerState.installing)) {
    overlay.style.display = 'none';
    return;
  }

  overlay.style.display = 'flex';
  if (ideCodeServerState.installing) {
    if (title) title.textContent = 'Installing Full VS Code (code-server)';
    if (sub) sub.textContent = ideCodeServerState.stage || 'Downloading and configuring native VS Code runtime...';
    if (progTrack) progTrack.style.display = 'block';
    if (progFill) progFill.style.width = Math.max(4, Math.min(100, ideCodeServerState.percent || 5)) + '%';
    if (primaryBtn) primaryBtn.style.display = 'none';
  } else if (ideCodeServerState.starting) {
    if (title) title.textContent = 'Starting Full VS Code...';
    if (sub) sub.textContent = 'Booting native loopback code-server on 127.0.0.1:' + (ideCodeServerState.port || 18080) + ' (takes ~2-3s).';
    if (progTrack) progTrack.style.display = 'block';
    if (progFill) progFill.style.width = '68%';
    if (primaryBtn) primaryBtn.style.display = 'none';
  } else if (!ideCodeServerState.installed) {
    if (title) title.textContent = 'Full VS Code IDE (code-server)';
    if (sub) {
      sub.textContent = ideCodeServerState.error
        ? ('Setup error: ' + ideCodeServerState.error)
        : 'Real VS Code workbench with OpenVSX extensions, full LSPs, integrated bash terminal, and Git — running natively on 127.0.0.1 (~185 MB one-time install).';
    }
    if (progTrack) progTrack.style.display = 'none';
    if (primaryBtn) {
      primaryBtn.style.display = 'inline-block';
      primaryBtn.textContent = 'Install & Launch VS Code';
      primaryBtn.setAttribute('data-action', 'install');
    }
  } else {
    if (title) title.textContent = 'Full VS Code Server Stopped';
    if (sub) {
      sub.textContent = ideCodeServerState.error
        ? ('Error: ' + ideCodeServerState.error)
        : 'code-server ' + (ideCodeServerState.version || '') + ' is installed and ready. Start it to resume full VS Code editing, terminal, and extensions.';
    }
    if (progTrack) progTrack.style.display = 'none';
    if (primaryBtn) {
      primaryBtn.style.display = 'inline-block';
      primaryBtn.textContent = 'Start Full VS Code';
      primaryBtn.setAttribute('data-action', 'start');
    }
  }
}

function loadCodeServerIntoIframe(url) {
  var frame = doc ? doc.getElementById('ag-ide-vscode-frame') : null;
  if (!frame || !url) return;
  if (frame.getAttribute('data-loaded-url') !== url) {
    frame.setAttribute('data-loaded-url', url);
    frame.src = url;
  }
}

function populateIdeWorkspaces() {
  return ideHostCall('roots', {}, 8000).then(function (res) {
    if (!res || !res.ok || !Array.isArray(res.roots)) return;
    ideWorkspaces = res.roots;
    var saved = readStorage(STORAGE_KEYS.ideWorkspace) || '';
    var hasSaved = false;
    for (var i = 0; i < ideWorkspaces.length; i++) {
      if (ideWorkspaces[i].path === saved) {
        hasSaved = true;
        break;
      }
    }
    if (hasSaved) {
      ideSelectedWorkspace = saved;
    } else if (!ideSelectedWorkspace && ideWorkspaces.length > 0) {
      ideSelectedWorkspace = ideWorkspaces[0].path;
    }

    var sel = doc ? doc.getElementById('ag-ide-ws-select') : null;
    if (!sel) return;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    for (var j = 0; j < ideWorkspaces.length; j++) {
      var opt = doc.createElement('option');
      opt.value = ideWorkspaces[j].path;
      opt.textContent = ideWorkspaces[j].name || ideWorkspaces[j].path;
      if (ideWorkspaces[j].path === ideSelectedWorkspace) opt.selected = true;
      sel.appendChild(opt);
    }
  });
}

function scheduleCodeServerInstallPoll() {
  stopCodeServerPoll();
  idePollTimer = setTimeout(function () {
    ideHostCall('codeserver_status', { port: ideCodeServerState.port }, 10000).then(function (res) {
      if (!res || res.unavailable) return;
      ideCodeServerState.installed = !!res.installed;
      ideCodeServerState.running = !!res.running;
      ideCodeServerState.installing = !!res.installing;
      ideCodeServerState.version = res.version || ideCodeServerState.version;
      ideCodeServerState.stage = res.installStage || '';
      ideCodeServerState.percent = res.installPercent || 0;
      ideCodeServerState.error = res.installError || '';
      renderIdeModeUi();

      if (ideCodeServerState.installing) {
        scheduleCodeServerInstallPoll();
      } else if (ideCodeServerState.installed && state.ideOpen && state.ideMode === 'vscode') {
        startCodeServerAndAttach();
      }
    });
  }, 1200);
}

function startCodeServerAndAttach(restart) {
  ideCodeServerState.starting = true;
  ideCodeServerState.error = '';
  renderIdeModeUi();

  var payload = {
    port: ideCodeServerState.port || 18080,
    theme: getCurrentVisualTheme()
  };
  if (ideSelectedWorkspace) payload.folder = ideSelectedWorkspace;

  return ideHostCall(restart ? 'codeserver_restart' : 'codeserver_start', payload, 40000).then(function (res) {
    ideCodeServerState.starting = false;
    if (res && res.ok && res.running) {
      ideCodeServerState.installed = true;
      ideCodeServerState.running = true;
      ideCodeServerState.port = res.port || 18080;
      ideCodeServerState.version = res.version || ideCodeServerState.version;
      ideCodeServerState.memoryKb = res.memoryKb || 0;
      ideCodeServerState.url = res.url || buildCodeServerUrl(ideCodeServerState.port, ideSelectedWorkspace);
      ideCodeServerState.error = '';
      renderIdeModeUi();
      loadCodeServerIntoIframe(ideCodeServerState.url);
    } else {
      ideCodeServerState.running = false;
      ideCodeServerState.installed = res && typeof res.installed === 'boolean' ? res.installed : ideCodeServerState.installed;
      ideCodeServerState.error = (res && res.error) ? res.error : 'Failed to start code-server';
      renderIdeModeUi();
    }
    return res;
  });
}

function stopCodeServerFromUi() {
  stopCodeServerPoll();
  return ideHostCall('codeserver_stop', { port: ideCodeServerState.port || 18080 }, 15000).then(function (res) {
    ideCodeServerState.running = false;
    ideCodeServerState.starting = false;
    ideCodeServerState.memoryKb = 0;
    var frame = doc ? doc.getElementById('ag-ide-vscode-frame') : null;
    if (frame) {
      frame.removeAttribute('data-loaded-url');
      frame.src = 'about:blank';
    }
    renderIdeModeUi();
    showBridgeToast('VS Code server stopped');
    return res;
  });
}

function triggerCodeServerInstallFromUi() {
  ideCodeServerState.installing = true;
  ideCodeServerState.stage = 'Starting native code-server installation...';
  ideCodeServerState.percent = 3;
  ideCodeServerState.error = '';
  renderIdeModeUi();

  return ideHostCall('codeserver_install', {}, 15000).then(function (res) {
    if (res && res.ok) {
      scheduleCodeServerInstallPoll();
    } else {
      ideCodeServerState.installing = false;
      ideCodeServerState.error = (res && res.error) ? res.error : 'Failed to launch installer';
      renderIdeModeUi();
    }
    return res;
  });
}

function syncCodeServerOnOpen() {
  populateIdeWorkspaces().then(function () {
    return ideHostCall('codeserver_status', { port: ideCodeServerState.port || 18080 }, 10000);
  }).then(function (res) {
    if (!res || res.unavailable) {
      // No native bridge (e.g. unit test mock) -> keep cleanly rendered without errors
      renderIdeModeUi();
      return;
    }
    ideCodeServerState.installed = !!res.installed;
    ideCodeServerState.running = !!res.running;
    ideCodeServerState.installing = !!res.installing;
    ideCodeServerState.port = res.port || 18080;
    ideCodeServerState.version = res.version || '';
    ideCodeServerState.memoryKb = res.memoryKb || 0;
    ideCodeServerState.stage = res.installStage || '';
    ideCodeServerState.percent = res.installPercent || 0;
    ideCodeServerState.error = res.installError || '';

    if (ideCodeServerState.installing) {
      renderIdeModeUi();
      scheduleCodeServerInstallPoll();
      return;
    }
    if (ideCodeServerState.running) {
      var url = buildCodeServerUrl(ideCodeServerState.port, ideSelectedWorkspace || res.folder);
      ideCodeServerState.url = url;
      renderIdeModeUi();
      loadCodeServerIntoIframe(url);
      return;
    }
    if (ideCodeServerState.installed) {
      startCodeServerAndAttach(false);
      return;
    }
    renderIdeModeUi();
  });
}

function setIdeMode(mode) {
  var next = mode === 'monaco' ? 'monaco' : 'vscode';
  state.ideMode = next;
  writeStorage(STORAGE_KEYS.ideMode, next);
  renderIdeModeUi();
  if (state.ideOpen && next === 'vscode') {
    syncCodeServerOnOpen();
  }
  return state.ideMode;
}

function applyIdeLayout() {
  if (!doc || !doc.body) return;
  var pane = doc.getElementById('ag-ide-pane');
  var edgeTab = doc.getElementById('ag-ide-edge-tab');
  var root = doc.getElementById('root');
  if (!pane) return;

  if (!state.ideOpen) {
    pane.classList.remove('ag-ide-open');
    if (edgeTab) edgeTab.style.display = 'flex';
    if (root && root.style) {
      root.style.marginRight = '';
      root.style.width = '';
    }
    return;
  }

  pane.classList.add('ag-ide-open');
  if (edgeTab) edgeTab.style.display = 'none';

  var splitter = doc.getElementById('ag-ide-splitter');
  if (isWideViewportForIdeSplit()) {
    var pct = Math.max(32, Math.min(82, ideSplitPercent));
    pane.style.width = pct + 'vw';
    if (splitter) splitter.style.display = 'block';
    if (root && root.style) {
      root.style.marginRight = pct + 'vw';
      root.style.width = (100 - pct) + 'vw';
    }
  } else {
    pane.style.width = '100vw';
    if (splitter) splitter.style.display = 'none';
    if (root && root.style) {
      root.style.marginRight = '';
      root.style.width = '';
    }
  }
}

function ensureIdePaneDom() {
  if (!doc || !doc.body) return null;
  ensureIdePanelStyles();
  var pane = doc.getElementById('ag-ide-pane');
  if (pane) return pane;

  var saved = parseInt(readStorage(STORAGE_KEYS.ideWidth) || '', 10);
  if (saved >= 32 && saved <= 82) ideSplitPercent = saved;
  var savedMode = readStorage(STORAGE_KEYS.ideMode);
  if (savedMode === 'monaco' || savedMode === 'vscode') {
    state.ideMode = savedMode;
  }

  pane = doc.createElement('div');
  pane.id = 'ag-ide-pane';
  pane.setAttribute('data-ag-mobile-bridge', 'true');
  pane.setAttribute('role', 'region');
  pane.setAttribute('aria-label', 'Antigravity Embedded IDE');

  var splitter = doc.createElement('div');
  splitter.id = 'ag-ide-splitter';
  splitter.setAttribute('aria-hidden', 'true');

  var dragging = false;
  splitter.addEventListener('pointerdown', function (ev) {
    dragging = true;
    splitter.classList.add('dragging');
    try { if (splitter.setPointerCapture) splitter.setPointerCapture(ev.pointerId); } catch (_) {}
  });
  splitter.addEventListener('pointermove', function (ev) {
    if (!dragging || !global.innerWidth) return;
    var rightWidth = global.innerWidth - ev.clientX;
    var pct = Math.round((rightWidth / global.innerWidth) * 100);
    ideSplitPercent = Math.max(32, Math.min(82, pct));
    applyIdeLayout();
  });
  splitter.addEventListener('pointerup', function () {
    if (!dragging) return;
    dragging = false;
    splitter.classList.remove('dragging');
    writeStorage(STORAGE_KEYS.ideWidth, ideSplitPercent);
  });

  var shell = doc.createElement('div');
  shell.id = 'ag-ide-shell';

  // Top Header Strip: Engine Switcher (VS Code | Monaco) + Workspace + Status + Controls
  var topbar = doc.createElement('div');
  topbar.id = 'ag-ide-topbar';

  var leftGrp = doc.createElement('div');
  leftGrp.className = 'ag-ide-bar-group';

  var seg = doc.createElement('div');
  seg.className = 'ag-ide-seg';

  var vsBtn = doc.createElement('button');
  vsBtn.id = 'ag-ide-mode-vscode';
  vsBtn.type = 'button';
  vsBtn.className = 'ag-ide-seg-btn';
  vsBtn.textContent = 'VS Code';
  vsBtn.addEventListener('click', function () { setIdeMode('vscode'); });

  var moBtn = doc.createElement('button');
  moBtn.id = 'ag-ide-mode-monaco';
  moBtn.type = 'button';
  moBtn.className = 'ag-ide-seg-btn';
  moBtn.textContent = 'Monaco';
  moBtn.addEventListener('click', function () { setIdeMode('monaco'); });

  seg.appendChild(vsBtn);
  seg.appendChild(moBtn);

  var wsSelect = doc.createElement('select');
  wsSelect.id = 'ag-ide-ws-select';
  wsSelect.setAttribute('aria-label', 'VS Code Workspace');
  wsSelect.addEventListener('change', function () {
    ideSelectedWorkspace = wsSelect.value || '';
    writeStorage(STORAGE_KEYS.ideWorkspace, ideSelectedWorkspace);
    if (ideCodeServerState.running && ideSelectedWorkspace) {
      var nextUrl = buildCodeServerUrl(ideCodeServerState.port, ideSelectedWorkspace);
      ideCodeServerState.url = nextUrl;
      loadCodeServerIntoIframe(nextUrl);
    }
  });

  leftGrp.appendChild(seg);
  leftGrp.appendChild(wsSelect);

  var rightGrp = doc.createElement('div');
  rightGrp.className = 'ag-ide-bar-group';

  var statusEl = doc.createElement('span');
  statusEl.id = 'ag-ide-cs-status';
  statusEl.textContent = 'VS Code';

  var popBtn = doc.createElement('button');
  popBtn.id = 'ag-ide-popout';
  popBtn.type = 'button';
  popBtn.className = 'ag-ide-icon-btn';
  popBtn.textContent = 'Full';
  popBtn.setAttribute('title', 'Open Full VS Code in dedicated fullscreen window');
  popBtn.addEventListener('click', function () {
    var targetUrl = ideCodeServerState.url || buildCodeServerUrl(ideCodeServerState.port, ideSelectedWorkspace);
    var res = triggerLocalPreview(targetUrl);
    if (!res.ok) {
      ideSplitPercent = ideSplitPercent >= 80 ? 56 : 82;
      applyIdeLayout();
    }
  });

  var pwrBtn = doc.createElement('button');
  pwrBtn.id = 'ag-ide-cs-power';
  pwrBtn.type = 'button';
  pwrBtn.className = 'ag-ide-icon-btn';
  pwrBtn.textContent = 'Stop';
  pwrBtn.addEventListener('click', function () {
    if (ideCodeServerState.running) {
      stopCodeServerFromUi();
    } else {
      startCodeServerAndAttach(false);
    }
  });

  var closeBtn = doc.createElement('button');
  closeBtn.id = 'ag-ide-close-btn';
  closeBtn.type = 'button';
  closeBtn.className = 'ag-ide-icon-btn';
  closeBtn.textContent = '\u00d7';
  closeBtn.setAttribute('title', 'Close IDE pane');
  closeBtn.setAttribute('aria-label', 'Close IDE');
  closeBtn.addEventListener('click', function () { setIdeOpen(false); });

  rightGrp.appendChild(statusEl);
  rightGrp.appendChild(popBtn);
  rightGrp.appendChild(pwrBtn);
  rightGrp.appendChild(closeBtn);

  topbar.appendChild(leftGrp);
  topbar.appendChild(rightGrp);

  // Body Stack: Full VS Code (code-server) + Offline Monaco
  var body = doc.createElement('div');
  body.id = 'ag-ide-body';

  var vsWrap = doc.createElement('div');
  vsWrap.id = 'ag-ide-vscode-wrap';

  var vsFrame = doc.createElement('iframe');
  vsFrame.id = 'ag-ide-vscode-frame';
  vsFrame.setAttribute('title', 'Antigravity Full VS Code IDE');
  vsFrame.setAttribute('allow', 'clipboard-read; clipboard-write');

  var overlay = doc.createElement('div');
  overlay.id = 'ag-ide-vscode-overlay';

  var card = doc.createElement('div');
  card.className = 'ag-ide-card';

  var cTitle = doc.createElement('div');
  cTitle.id = 'ag-ide-card-title';
  cTitle.className = 'ag-ide-card-title';
  cTitle.textContent = 'Full VS Code IDE (code-server)';

  var cSub = doc.createElement('div');
  cSub.id = 'ag-ide-card-sub';
  cSub.className = 'ag-ide-card-sub';
  cSub.textContent = 'Checking local code-server status...';

  var progTrack = doc.createElement('div');
  progTrack.id = 'ag-ide-prog-track';
  progTrack.className = 'ag-ide-progress-track';
  var progFill = doc.createElement('div');
  progFill.id = 'ag-ide-prog-fill';
  progFill.className = 'ag-ide-progress-fill';
  progTrack.appendChild(progFill);

  var actions = doc.createElement('div');
  actions.className = 'ag-ide-card-actions';

  var primaryBtn = doc.createElement('button');
  primaryBtn.id = 'ag-ide-primary-action';
  primaryBtn.type = 'button';
  primaryBtn.className = 'ag-ide-btn-primary';
  primaryBtn.textContent = 'Start Full VS Code';
  primaryBtn.addEventListener('click', function () {
    var act = primaryBtn.getAttribute('data-action');
    if (act === 'install') {
      triggerCodeServerInstallFromUi();
    } else {
      startCodeServerAndAttach(false);
    }
  });

  var fallbackBtn = doc.createElement('button');
  fallbackBtn.id = 'ag-ide-fallback-monaco';
  fallbackBtn.type = 'button';
  fallbackBtn.className = 'ag-ide-btn-ghost';
  fallbackBtn.textContent = 'Use Offline Monaco';
  fallbackBtn.addEventListener('click', function () { setIdeMode('monaco'); });

  actions.appendChild(primaryBtn);
  actions.appendChild(fallbackBtn);

  card.appendChild(cTitle);
  card.appendChild(cSub);
  card.appendChild(progTrack);
  card.appendChild(actions);
  overlay.appendChild(card);

  vsWrap.appendChild(vsFrame);
  vsWrap.appendChild(overlay);

  var moWrap = doc.createElement('div');
  moWrap.id = 'ag-ide-monaco-wrap';

  var iframe = doc.createElement('iframe');
  iframe.id = 'ag-ide-frame';
  iframe.setAttribute('title', 'Antigravity Offline Monaco IDE');
  iframe.src = './ide/index.html';
  moWrap.appendChild(iframe);

  body.appendChild(vsWrap);
  body.appendChild(moWrap);

  shell.appendChild(topbar);
  shell.appendChild(body);
  pane.appendChild(splitter);
  pane.appendChild(shell);
  doc.body.appendChild(pane);

  renderIdeModeUi();
  return pane;
}

function setIdeOpen(open, opts) {
  state.ideOpen = !!open;
  if (state.ideOpen) {
    var pane = ensureIdePaneDom();
    if (opts && (opts.mode === 'monaco' || opts.mode === 'vscode')) {
      state.ideMode = opts.mode;
      writeStorage(STORAGE_KEYS.ideMode, opts.mode);
    } else if (opts && opts.filePath) {
      state.ideMode = 'monaco';
    }
    applyIdeLayout();
    renderIdeModeUi();

    var iframe = doc ? doc.getElementById('ag-ide-frame') : null;
    if (iframe && iframe.contentWindow) {
      var targetOrigin = getIdeTargetOrigin();
      var visualTheme = getCurrentVisualTheme();
      try {
        iframe.contentWindow.postMessage({ type: 'ag-ide-theme', theme: visualTheme }, targetOrigin);
        if (opts && opts.filePath) {
          iframe.contentWindow.postMessage({
            type: 'ag-ide-open-file',
            path: opts.filePath,
            line: opts.line || 1,
            col: opts.col || 1
          }, targetOrigin);
        }
      } catch (_) {}
    }

    if (state.ideMode === 'vscode') {
      syncCodeServerOnOpen();
    }
    if (pane) syncDrawerState();
  } else {
    stopCodeServerPoll();
    applyIdeLayout();
    syncDrawerState();
  }
  return state.ideOpen;
}

function handleIdeMessage(ev) {
  if (!ev || !ev.data || typeof ev.data !== 'object') return;
  try {
    var expected = getIdeTargetOrigin();
    if (expected !== '*' && ev.origin && ev.origin !== expected) return;
  } catch (_) {}

  var type = ev.data.type;
  if (type === 'ag-ide-close') {
    setIdeOpen(false);
    return;
  }
  if (type === 'ag-ide-send-to-chat' && typeof ev.data.text === 'string' && ev.data.text) {
    if (!isWideViewportForIdeSplit()) {
      setIdeOpen(false);
    }
    var composer = findComposer();
    if (composer && insertTextIntoEditable(composer, ev.data.text, '\n')) {
      showBridgeToast('Inserted ' + (ev.data.relPath || 'selection') + ' into chat');
    } else {
      state.pendingShare = { formatted: ev.data.text };
      showShareBanner();
      showBridgeToast('Tap banner to paste into chat');
    }
  }
}

function installIdePanel() {
  if (!doc || !doc.body) return;
  ensureIdePanelStyles();

  if (!doc.getElementById('ag-ide-edge-tab')) {
    var edgeTab = doc.createElement('button');
    edgeTab.id = 'ag-ide-edge-tab';
    edgeTab.type = 'button';
    edgeTab.setAttribute('data-ag-mobile-bridge', 'true');
    edgeTab.setAttribute('title', 'Open Antigravity IDE — Full VS Code & Monaco (Ctrl+Shift+E)');
    edgeTab.setAttribute('aria-label', 'Open Antigravity IDE');
    edgeTab.textContent = 'IDE';
    edgeTab.addEventListener('click', function () {
      setIdeOpen(!state.ideOpen);
    });
    doc.body.appendChild(edgeTab);
  }

  if (!ideMessageHooked) {
    ideMessageHooked = true;
    try {
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('message', handleIdeMessage);
        global.addEventListener('resize', function () {
          if (state.ideOpen) applyIdeLayout();
        });
        global.addEventListener('keydown', function (ev) {
          var mod = ev.ctrlKey || ev.metaKey;
          if ((mod && ev.shiftKey && (ev.key === 'E' || ev.key === 'e'))
              || (ev.altKey && !mod && (ev.key === 'i' || ev.key === 'I'))) {
            ev.preventDefault();
            setIdeOpen(!state.ideOpen);
          }
        });
      }
    } catch (_) {}
  }
}
