/**
 * patches/mobile_bridge/ide_panel.js - Resizable Split-Pane Embedded Monaco IDE host.
 *
 * Mounts a sleek, low-profile right-edge "IDE" rail tab (zero floating pill clutter),
 * supports Ctrl+Shift+E / Alt+I shortcuts, Settings -> Android Tools button, and
 * full two-way postMessage integration with ./ide/index.html (theme sync +
 * "Ask Agent" selection injection into the Antigravity chat composer).
 */
var ideStylesInjected = false;
var ideMessageHooked = false;
var ideSplitPercent = 52;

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
    '  background: rgba(15,23,42,0.78); color: #38bdf8;',
    '  font: 700 10px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;',
    '  letter-spacing: 0.08em; writing-mode: vertical-rl; text-orientation: mixed;',
    '  display: flex; align-items: center; justify-content: center;',
    '  opacity: 0.72; transition: opacity 0.15s ease, width 0.15s ease;',
    '}',
    '#ag-ide-edge-tab:hover { opacity: 1; width: 26px; }',
    'html.light #ag-ide-edge-tab {',
    '  background: rgba(248,250,252,0.92); color: #0284c7; border-color: rgba(15,23,42,0.18);',
    '}',
    '#ag-ide-pane {',
    '  position: fixed; top: 0; right: 0; bottom: 0; z-index: 2147482950;',
    '  display: none; flex-direction: row;',
    '  background: #0f141c; border-left: 1px solid rgba(148,163,184,0.24);',
    '  box-shadow: -10px 0 32px rgba(0,0,0,0.42);',
    '}',
    'html.light #ag-ide-pane { background: #ffffff; border-left-color: rgba(15,23,42,0.14); }',
    '#ag-ide-pane.ag-ide-open { display: flex; }',
    '#ag-ide-splitter {',
    '  width: 6px; flex: 0 0 6px; cursor: col-resize;',
    '  background: transparent; transition: background 0.15s ease;',
    '}',
    '#ag-ide-splitter:hover, #ag-ide-splitter.dragging { background: #38bdf8; }',
    '#ag-ide-frame {',
    '  flex: 1 1 auto; width: 100%; height: 100%; border: 0; background: transparent;',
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
    var pct = Math.max(32, Math.min(75, ideSplitPercent));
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
  if (saved >= 32 && saved <= 75) ideSplitPercent = saved;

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
    ideSplitPercent = Math.max(32, Math.min(75, pct));
    applyIdeLayout();
  });
  splitter.addEventListener('pointerup', function () {
    if (!dragging) return;
    dragging = false;
    splitter.classList.remove('dragging');
    writeStorage(STORAGE_KEYS.ideWidth, ideSplitPercent);
  });

  var iframe = doc.createElement('iframe');
  iframe.id = 'ag-ide-frame';
  iframe.setAttribute('title', 'Antigravity Embedded IDE');
  iframe.src = './ide/index.html';

  pane.appendChild(splitter);
  pane.appendChild(iframe);
  doc.body.appendChild(pane);
  return pane;
}

function setIdeOpen(open, opts) {
  state.ideOpen = !!open;
  if (state.ideOpen) {
    var pane = ensureIdePaneDom();
    applyIdeLayout();
    var iframe = doc ? doc.getElementById('ag-ide-frame') : null;
    if (iframe && iframe.contentWindow) {
      var targetOrigin = getIdeTargetOrigin();
      var visualTheme = (doc && doc.documentElement && doc.documentElement.classList.contains('light')) ? 'light' : 'dark';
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
    if (pane) syncDrawerState();
  } else {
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
    edgeTab.setAttribute('title', 'Open Antigravity Embedded IDE (Ctrl+Shift+E)');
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
