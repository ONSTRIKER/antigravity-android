/**
 * patches/mobile_bridge/desktop_clipboard.js - Desktop Mouse & Trackpad Right-Click
 * Context Menu (Copy, Cut, Paste, Paste Image, Select All) + Native Android Clipboard
 * Read/Write Bridge + Ctrl/Cmd Keyboard Shortcut Parity.
 */
var DESKTOP_CTX_STYLE_ID = 'ag-desktop-ctx-styles';
var DESKTOP_CTX_MENU_ID = 'ag-desktop-ctx-menu';
var LOOPBACK_CLIPBOARD_URL = 'http://127.0.0.1:8088/api/clipboard';

var desktopCtxMenuEl = null;
var desktopCtxTarget = null;
var desktopSavedRange = null;
var desktopSavedInputSel = null;

function ensureDesktopClipboardStyles() {
  if (!doc || doc.getElementById(DESKTOP_CTX_STYLE_ID)) return;
  var style = doc.createElement('style');
  style.id = DESKTOP_CTX_STYLE_ID;
  style.textContent = [
    'pre, code, .prose, [class*="markdown"], [data-testid*="message"], [role="article"], .markdown-body {',
    '  -webkit-user-select: text !important;',
    '  user-select: text !important;',
    '}',
    '#' + DESKTOP_CTX_MENU_ID + ' {',
    '  position: fixed; z-index: 2147483646; min-width: 192px; padding: 5px;',
    '  border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
    '  font-size: 13px; line-height: 1.35; backdrop-filter: blur(16px);',
    '  background: rgba(17, 23, 36, 0.97); color: #f1f5f9;',
    '  border: 1px solid rgba(148, 163, 184, 0.26);',
    '  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5); display: none;',
    '}',
    'html.light #' + DESKTOP_CTX_MENU_ID + ' {',
    '  background: rgba(255, 255, 255, 0.98); color: #0f172a;',
    '  border: 1px solid rgba(15, 23, 42, 0.15);',
    '  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.18);',
    '}',
    '.ag-dctx-item {',
    '  display: flex; align-items: center; justify-content: space-between; gap: 18px;',
    '  width: 100%; border: 0; background: transparent; color: inherit;',
    '  padding: 7px 11px; border-radius: 7px; cursor: pointer; text-align: left; font-size: 13px;',
    '}',
    '.ag-dctx-item:hover:not(:disabled) {',
    '  background: rgba(56, 189, 248, 0.20);',
    '}',
    '.ag-dctx-item:disabled {',
    '  opacity: 0.38; cursor: default;',
    '}',
    '.ag-dctx-sep {',
    '  height: 1px; margin: 4px 6px; background: rgba(148, 163, 184, 0.18);',
    '}',
    '.ag-dctx-kbd {',
    '  font-size: 11px; opacity: 0.62; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;',
    '}'
  ].join('\n');
  (doc.head || doc.documentElement || doc.body).appendChild(style);
}

function resolveEditableContainer(el) {
  if (!el || el.nodeType !== 1) return null;
  if (isEditableElement(el)) return el;
  try {
    if (el.closest) {
      var ce = el.closest('textarea, input, [contenteditable="true"], [role="textbox"]');
      if (ce && isEditableElement(ce)) return ce;
    }
  } catch (_) {}
  return null;
}

function getDesktopSelectedText(hintTarget) {
  var candidates = [];
  if (hintTarget) candidates.push(hintTarget);
  if (doc && doc.activeElement && doc.activeElement !== hintTarget) candidates.push(doc.activeElement);
  for (var i = 0; i < candidates.length; i++) {
    var el = candidates[i];
    var tag = el && el.tagName ? el.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      try {
        var s = el.selectionStart;
        var e = el.selectionEnd;
        if (typeof s === 'number' && typeof e === 'number' && e > s) {
          return String(el.value || '').slice(s, e);
        }
      } catch (_) {}
    }
  }
  if (desktopSavedInputSel && desktopSavedInputSel.el) {
    try {
      var iel = desktopSavedInputSel.el;
      if (desktopSavedInputSel.end > desktopSavedInputSel.start) {
        return String(iel.value || '').slice(desktopSavedInputSel.start, desktopSavedInputSel.end);
      }
    } catch (_) {}
  }
  try {
    var sel = global.getSelection ? global.getSelection() : null;
    if (sel && !sel.isCollapsed) {
      var str = sel.toString();
      if (str) return str;
    }
  } catch (_) {}
  if (desktopSavedRange) {
    try {
      var rStr = desktopSavedRange.toString();
      if (rStr) return rStr;
    } catch (_) {}
  }
  return '';
}

function captureCurrentSelectionSnapshot(target) {
  desktopSavedRange = null;
  desktopSavedInputSel = null;
  var check = resolveEditableContainer(target) || (doc ? doc.activeElement : null);
  var tag = check && check.tagName ? check.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'INPUT') {
    try {
      if (typeof check.selectionStart === 'number' && typeof check.selectionEnd === 'number') {
        desktopSavedInputSel = {
          el: check,
          start: check.selectionStart,
          end: check.selectionEnd
        };
      }
    } catch (_) {}
  }
  try {
    var sel = global.getSelection ? global.getSelection() : null;
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      desktopSavedRange = sel.getRangeAt(0).cloneRange();
    }
  } catch (_) {}
}

function restoreSavedSelectionSnapshot() {
  if (desktopSavedInputSel && desktopSavedInputSel.el) {
    try {
      desktopSavedInputSel.el.focus();
      desktopSavedInputSel.el.setSelectionRange(desktopSavedInputSel.start, desktopSavedInputSel.end);
    } catch (_) {}
  } else if (desktopSavedRange && global.getSelection) {
    try {
      var sel = global.getSelection();
      sel.removeAllRanges();
      sel.addRange(desktopSavedRange);
    } catch (_) {}
  }
}

function fallbackExecCopy(text) {
  if (!doc || !doc.body) return false;
  try {
    var ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    doc.body.appendChild(ta);
    ta.select();
    var ok = typeof doc.execCommand === 'function' && doc.execCommand('copy');
    doc.body.removeChild(ta);
    return !!ok;
  } catch (_) {
    return false;
  }
}

function writeDesktopClipboardText(text) {
  var str = String(text == null ? '' : text);
  if (!str) return Promise.resolve(false);
  state.clipboardWrites = (state.clipboardWrites || 0) + 1;

  // Tier 1: Synchronous native AndroidBridge (v2.8.2+)
  var android = getAndroid();
  try {
    if (android && typeof android.writeClipboardText === 'function') {
      if (android.writeClipboardText(getNativeToken(), str)) {
        return Promise.resolve(true);
      }
    }
  } catch (_) {}

  // Tier 2: Standard Web Clipboard API -> Tier 3: Loopback gateway -> execCommand
  var navClip = global.navigator && global.navigator.clipboard;
  if (navClip && typeof navClip.writeText === 'function') {
    return navClip.writeText(str).then(function () {
      return true;
    }).catch(function () {
      return writeLoopbackClipboardText(str);
    });
  }
  return writeLoopbackClipboardText(str);
}

function writeLoopbackClipboardText(str) {
  if (typeof global.fetch === 'function') {
    return global.fetch(LOOPBACK_CLIPBOARD_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set', text: str })
    }).then(function (r) {
      return r && r.ok ? r.json() : null;
    }).then(function (j) {
      return !!(j && j.ok) || fallbackExecCopy(str);
    }).catch(function () {
      return fallbackExecCopy(str);
    });
  }
  return Promise.resolve(fallbackExecCopy(str));
}

function readDesktopClipboardText() {
  state.clipboardReads = (state.clipboardReads || 0) + 1;

  // Tier 1: Synchronous native AndroidBridge (v2.8.2+)
  var android = getAndroid();
  try {
    if (android && typeof android.readClipboardText === 'function') {
      var nativeTxt = android.readClipboardText(getNativeToken());
      if (typeof nativeTxt === 'string' && nativeTxt.length > 0) {
        return Promise.resolve(nativeTxt);
      }
    }
  } catch (_) {}

  // Tier 2: Standard Web Clipboard API -> Tier 3: Loopback power-bridge -> SystemGatewayServer
  var navClip = global.navigator && global.navigator.clipboard;
  if (navClip && typeof navClip.readText === 'function') {
    return navClip.readText().then(function (txt) {
      if (typeof txt === 'string' && txt.length > 0) return txt;
      return readLoopbackClipboardText();
    }).catch(function () {
      return readLoopbackClipboardText();
    });
  }
  return readLoopbackClipboardText();
}

function readLoopbackClipboardText() {
  if (typeof global.fetch !== 'function') return Promise.resolve('');
  return global.fetch(LOOPBACK_CLIPBOARD_URL, { method: 'GET' }).then(function (r) {
    return r && r.ok ? r.json() : null;
  }).then(function (j) {
    return (j && j.ok && typeof j.text === 'string') ? j.text : '';
  }).catch(function () {
    return '';
  });
}

function desktopCopyAction(target) {
  var txt = getDesktopSelectedText(target);
  if (!txt) return Promise.resolve(false);
  return writeDesktopClipboardText(txt).then(function (ok) {
    if (ok) showBridgeToast('Copied to clipboard');
    return ok;
  });
}

function desktopCutAction(target) {
  var ed = resolveEditableContainer(target) || resolveEditableContainer(doc ? doc.activeElement : null);
  var txt = getDesktopSelectedText(ed || target);
  if (!txt || !ed) return Promise.resolve(false);
  return writeDesktopClipboardText(txt).then(function (ok) {
    restoreSavedSelectionSnapshot();
    var tag = (ed.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      try {
        var s = typeof ed.selectionStart === 'number' ? ed.selectionStart : 0;
        var e = typeof ed.selectionEnd === 'number' ? ed.selectionEnd : s;
        if (e > s) {
          var next = String(ed.value || '').slice(0, s) + String(ed.value || '').slice(e);
          setNativeControlValue(ed, next);
          try { ed.setSelectionRange(s, s); } catch (_) {}
          dispatchInputEvents(ed, '');
        }
      } catch (_) {}
    } else {
      try {
        if (doc && typeof doc.execCommand === 'function') doc.execCommand('delete');
      } catch (_) {}
    }
    if (ok) showBridgeToast('Cut to clipboard');
    return ok;
  });
}

function pasteTextIntoTerminal(termTarget, txt) {
  if (!txt) return false;
  var ta = null;
  if (termTarget && (termTarget.tagName || '').toUpperCase() === 'TEXTAREA') {
    ta = termTarget;
  } else if (termTarget && termTarget.closest) {
    var root = termTarget.closest('.xterm, [data-terminal="true"]');
    if (root && root.querySelector) {
      ta = root.querySelector('textarea.xterm-helper-textarea, textarea');
    }
  }
  if (!ta && state.lastTerminal) ta = state.lastTerminal;
  if (!ta) return false;
  try { ta.focus(); } catch (_) {}
  try {
    if (typeof global.DataTransfer === 'function' && typeof global.ClipboardEvent === 'function') {
      var dt = new global.DataTransfer();
      dt.setData('text/plain', txt);
      var pev = new global.ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      pev.__agSyntheticPaste = true;
      ta.dispatchEvent(pev);
      return true;
    }
  } catch (_) {}
  return insertTextIntoEditable(ta, txt, false);
}

function desktopPasteAction(target) {
  var rawTarget = target || (doc ? doc.activeElement : null);
  var inTerm = isTerminalElement(rawTarget);
  var ed = inTerm ? null : (resolveEditableContainer(rawTarget) || findComposer());
  if (!inTerm && !ed) return Promise.resolve(false);

  return readDesktopClipboardText().then(function (txt) {
    if (txt) {
      if (inTerm) {
        return pasteTextIntoTerminal(rawTarget, txt);
      }
      if (desktopSavedInputSel && desktopSavedInputSel.el === ed) {
        restoreSavedSelectionSnapshot();
      }
      return insertTextIntoEditable(ed, txt, false);
    }
    if (hasNativeClipboardImage()) {
      return pasteImageFromNativeClipboard();
    }
    showBridgeToast('Clipboard is empty');
    return false;
  });
}

function desktopSelectAllAction(target) {
  var ed = resolveEditableContainer(target) || resolveEditableContainer(doc ? doc.activeElement : null);
  if (ed) {
    var tag = (ed.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      try {
        ed.focus();
        ed.select();
        return true;
      } catch (_) {}
    }
    try {
      ed.focus();
      var range = doc.createRange();
      range.selectNodeContents(ed);
      var sel = global.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch (_) {}
  }
  var block = target && target.closest
    ? target.closest('pre, code, [data-testid*="message"], [role="article"], .prose, .markdown-body')
    : null;
  if (block && doc && global.getSelection) {
    try {
      var r = doc.createRange();
      r.selectNodeContents(block);
      var s = global.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      return true;
    } catch (_) {}
  }
  try {
    return !!(doc && typeof doc.execCommand === 'function' && doc.execCommand('selectAll'));
  } catch (_) {
    return false;
  }
}

function hideDesktopContextMenu() {
  if (desktopCtxMenuEl) {
    desktopCtxMenuEl.style.display = 'none';
  }
}

function ensureDesktopContextMenu() {
  if (desktopCtxMenuEl && desktopCtxMenuEl.isConnected) return desktopCtxMenuEl;
  ensureDesktopClipboardStyles();
  var menu = doc.createElement('div');
  menu.id = DESKTOP_CTX_MENU_ID;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('data-ag-mobile-bridge', 'true');
  menu.innerHTML = [
    '<button type="button" class="ag-dctx-item" data-ag-ctx="copy"><span>Copy</span><span class="ag-dctx-kbd">Ctrl/⌘C</span></button>',
    '<button type="button" class="ag-dctx-item" data-ag-ctx="cut"><span>Cut</span><span class="ag-dctx-kbd">Ctrl/⌘X</span></button>',
    '<button type="button" class="ag-dctx-item" data-ag-ctx="paste"><span>Paste</span><span class="ag-dctx-kbd">Ctrl/⌘V</span></button>',
    '<button type="button" class="ag-dctx-item" data-ag-ctx="pasteImage"><span>Paste Image</span><span class="ag-dctx-kbd">IMG</span></button>',
    '<div class="ag-dctx-sep"></div>',
    '<button type="button" class="ag-dctx-item" data-ag-ctx="selectAll"><span>Select All</span><span class="ag-dctx-kbd">Ctrl/⌘A</span></button>'
  ].join('');
  menu.addEventListener('pointerdown', function (ev) {
    ev.preventDefault();
    ev.stopPropagation();
  });
  menu.addEventListener('mousedown', function (ev) {
    ev.preventDefault();
    ev.stopPropagation();
  });
  menu.addEventListener('click', function (ev) {
    var item = ev.target && ev.target.closest ? ev.target.closest('[data-ag-ctx]') : null;
    if (!item || item.disabled) return;
    var act = item.getAttribute('data-ag-ctx');
    var tgt = desktopCtxTarget;
    hideDesktopContextMenu();
    if (act === 'copy') desktopCopyAction(tgt);
    else if (act === 'cut') desktopCutAction(tgt);
    else if (act === 'paste') desktopPasteAction(tgt);
    else if (act === 'pasteImage') pasteImageFromNativeClipboard();
    else if (act === 'selectAll') desktopSelectAllAction(tgt);
  });
  (doc.body || doc.documentElement).appendChild(menu);
  desktopCtxMenuEl = menu;
  return menu;
}

function openDesktopContextMenu(ev) {
  var target = ev.target;
  if (!target || isOwnBridgeElement(target)) return;
  // Let Monaco code editor handle its own native right-click menu when inside .monaco-editor
  if (target.closest && target.closest('.monaco-editor')) return;

  captureCurrentSelectionSnapshot(target);
  var sel = getDesktopSelectedText(target);
  var ed = resolveEditableContainer(target);
  var inTerm = isTerminalElement(target);
  var canPasteTarget = !!(ed || inTerm || findComposer());
  var hasImg = hasNativeClipboardImage();

  ev.preventDefault();
  desktopCtxTarget = target;
  state.contextMenuOpens = (state.contextMenuOpens || 0) + 1;

  var menu = ensureDesktopContextMenu();
  var copyBtn = menu.querySelector('[data-ag-ctx="copy"]');
  var cutBtn = menu.querySelector('[data-ag-ctx="cut"]');
  var pasteBtn = menu.querySelector('[data-ag-ctx="paste"]');
  var pasteImgBtn = menu.querySelector('[data-ag-ctx="pasteImage"]');

  if (copyBtn) copyBtn.disabled = !sel;
  if (cutBtn) cutBtn.disabled = !(sel && ed);
  if (pasteBtn) {
    pasteBtn.disabled = !canPasteTarget;
    pasteBtn.firstChild.textContent = (ed || inTerm) ? 'Paste' : 'Paste to Chat';
  }
  if (pasteImgBtn) {
    pasteImgBtn.style.display = hasImg ? 'flex' : 'none';
    pasteImgBtn.disabled = !hasImg;
  }

  menu.style.display = 'block';
  var vw = global.innerWidth || 1280;
  var vh = global.innerHeight || 800;
  var rect = menu.getBoundingClientRect ? menu.getBoundingClientRect() : { width: 196, height: 156 };
  var mw = rect.width || 196;
  var mh = rect.height || 156;
  var x = Math.max(8, Math.min(ev.clientX || 16, vw - mw - 8));
  var y = Math.max(8, Math.min(ev.clientY || 16, vh - mh - 8));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
}

function installDesktopClipboardAndContextMenu() {
  if (!doc || state.desktopClipboardInstalled) return;
  state.desktopClipboardInstalled = true;
  global.__agMacClipboardInstalled = true;

  ensureDesktopClipboardStyles();

  doc.addEventListener('contextmenu', openDesktopContextMenu, true);

  doc.addEventListener('mousedown', function (ev) {
    if (desktopCtxMenuEl && desktopCtxMenuEl.style.display === 'block') {
      if (!desktopCtxMenuEl.contains(ev.target)) hideDesktopContextMenu();
    }
  }, true);

  doc.addEventListener('keydown', function (ev) {
    if (!ev) return;
    if (ev.key === 'Escape') {
      hideDesktopContextMenu();
      return;
    }
    if (ev.altKey) return;
    var key = String(ev.key || '').toLowerCase();
    var isMeta = !!ev.metaKey && !ev.ctrlKey;
    var isCtrl = !!ev.ctrlKey && !ev.metaKey;
    if (!isMeta && !isCtrl) return;

    var target = ev.target || doc.activeElement;
    if (isTerminalElement(target)) {
      if (key === 'c' && (isMeta || ev.shiftKey || getDesktopSelectedText(target).length > 0)) {
        ev.preventDefault();
        ev.stopPropagation();
        desktopCopyAction(target);
        return;
      }
      if (key === 'v' && (isMeta || ev.shiftKey)) {
        ev.preventDefault();
        ev.stopPropagation();
        desktopPasteAction(target);
        return;
      }
      return;
    }

    if (isMeta && !ev.shiftKey) {
      if (key === 'c' && getDesktopSelectedText(target)) {
        ev.preventDefault();
        ev.stopPropagation();
        desktopCopyAction(target);
      } else if (key === 'x' && resolveEditableContainer(target)) {
        ev.preventDefault();
        ev.stopPropagation();
        captureCurrentSelectionSnapshot(target);
        desktopCutAction(target);
      } else if (key === 'v' && (resolveEditableContainer(target) || findComposer())) {
        ev.preventDefault();
        ev.stopPropagation();
        captureCurrentSelectionSnapshot(target);
        desktopPasteAction(target);
      } else if (key === 'a') {
        if (desktopSelectAllAction(target)) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      }
    }
  }, true);

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('blur', hideDesktopContextMenu);
    global.addEventListener('resize', hideDesktopContextMenu);
  }
}
