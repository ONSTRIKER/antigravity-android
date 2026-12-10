(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // 1. Dual-Mode Transport (Native AndroidBridge.ideInvoke OR HTTP /ide/api)
  // -------------------------------------------------------------------------
  var reqSeq = 0;
  var pendingCalls = Object.create(null);

  function getHostWindow() {
    try {
      if (window.parent && window.parent !== window && window.parent.location.origin === window.location.origin) {
        return window.parent;
      }
    } catch (_) {}
    return window;
  }

  function hasNativeIdeBridge() {
    try {
      var host = getHostWindow();
      var android = host.Android || host.AndroidBridge;
      var tok = host.__AG_NATIVE_BRIDGE_TOKEN__;
      return !!(android && typeof android.ideInvoke === 'function' && typeof tok === 'string' && tok.length > 0);
    } catch (_) {
      return false;
    }
  }

  function installResolverHook() {
    var host = getHostWindow();
    if (!host.__agIdePending) {
      host.__agIdePending = Object.create(null);
    }
    host.__agIdeResolve = function (reqId, responseJsonStr) {
      var entry = host.__agIdePending[reqId];
      if (!entry) return;
      delete host.__agIdePending[reqId];
      clearTimeout(entry.timer);
      try {
        entry.resolve(typeof responseJsonStr === 'string' ? JSON.parse(responseJsonStr) : responseJsonStr);
      } catch (e) {
        entry.resolve({ ok: false, error: 'invalid json response' });
      }
    };
  }
  installResolverHook();

  function ideCall(action, payload) {
    var body = Object.assign({ action: action }, payload || {});
    if (hasNativeIdeBridge()) {
      return new Promise(function (resolve) {
        var host = getHostWindow();
        var android = host.Android || host.AndroidBridge;
        var tok = host.__AG_NATIVE_BRIDGE_TOKEN__;
        var id = 'ide_' + (++reqSeq) + '_' + Date.now();
        var timer = setTimeout(function () {
          if (host.__agIdePending && host.__agIdePending[id]) {
            delete host.__agIdePending[id];
            resolve({ ok: false, error: 'native bridge timeout' });
          }
        }, 20000);
        host.__agIdePending[id] = { resolve: resolve, timer: timer };
        try {
          var accepted = android.ideInvoke(tok, id, action, JSON.stringify(body));
          if (accepted === false) {
            delete host.__agIdePending[id];
            clearTimeout(timer);
            resolve({ ok: false, error: 'native bridge rejected request' });
          }
        } catch (e) {
          delete host.__agIdePending[id];
          clearTimeout(timer);
          resolve({ ok: false, error: String(e && e.message ? e.message : e) });
        }
      });
    }
    // Fallback HTTP API (used for standalone browser E2E testing & dev server)
    return fetch('./api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then(function (r) { return r.json(); })
      .catch(function (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; });
  }

  // -------------------------------------------------------------------------
  // 2. State & DOM References
  // -------------------------------------------------------------------------
  var state = {
    monaco: null,
    editor: null,
    diffEditor: null,
    workspaces: [],
    currentRoot: '',
    expandedDirs: Object.create(null),
    tabs: [], // { key, path, relPath, name, language, isDiff, staged, model, origModel, modModel, savedContent, dirty }
    activeTabKey: '',
    flatFilesCache: [],
    gitStatus: null,
    wordWrap: true,
    minimap: window.innerWidth >= 820,
    diffSideBySide: window.innerWidth >= 740,
    theme: 'dark',
    paletteMode: 'files',
    paletteItems: [],
    paletteSelected: 0
  };

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    workspaceSelect: $('workspace-select'),
    sidebar: $('ide-sidebar'),
    fileTree: $('file-tree'),
    tabsBar: $('tabs-bar'),
    breadcrumbPath: $('breadcrumb-path'),
    welcome: $('ide-welcome'),
    editorHost: $('monaco-editor-host'),
    diffHost: $('monaco-diff-host'),
    btnSave: $('btn-save'),
    btnDiffInline: $('btn-diff-inline'),
    btnWordWrap: $('btn-word-wrap'),
    btnMinimap: $('btn-minimap'),
    statusBranch: $('status-branch'),
    statusProblems: $('status-problems'),
    statusMessage: $('status-message'),
    statusCursor: $('status-cursor'),
    statusLang: $('status-lang'),
    gitBadge: $('git-badge'),
    gitBranchBar: $('git-branch-bar'),
    gitChanges: $('git-changes'),
    gitLogList: $('git-log-list'),
    gitCommitMsg: $('git-commit-msg'),
    problemsBadge: $('problems-badge'),
    problemsList: $('problems-list'),
    searchInput: $('search-input'),
    searchCase: $('search-case'),
    searchRegex: $('search-regex'),
    searchMeta: $('search-meta'),
    searchResults: $('search-results'),
    paletteBackdrop: $('palette-backdrop'),
    paletteInput: $('palette-input'),
    paletteList: $('palette-list'),
    promptBackdrop: $('prompt-backdrop'),
    promptTitle: $('prompt-title'),
    promptInput: $('prompt-input'),
    promptOk: $('prompt-ok'),
    promptCancel: $('prompt-cancel')
  };

  var statusTimer = 0;
  function setStatus(msg) {
    els.statusMessage.textContent = msg || '';
    if (statusTimer) clearTimeout(statusTimer);
    if (msg) {
      statusTimer = setTimeout(function () {
        els.statusMessage.textContent = '';
      }, 3200);
    }
  }

  function applyTheme(themeName) {
    var dark = themeName !== 'light';
    state.theme = dark ? 'dark' : 'light';
    document.documentElement.classList.toggle('light', !dark);
    document.documentElement.classList.toggle('dark', dark);
    if (state.monaco) {
      state.monaco.editor.setTheme(dark ? 'vs-dark' : 'vs');
    }
  }

  function detectInitialTheme() {
    try {
      var host = getHostWindow();
      if (host.__AG_RESOLVED_THEME__ === 'light') return 'light';
      if (host.document && host.document.documentElement.classList.contains('light')) return 'light';
    } catch (_) {}
    return 'dark';
  }
  applyTheme(detectInitialTheme());

  // -------------------------------------------------------------------------
  // 3. Offline Monaco Initialization (Zero External CDN / CSP-Safe Workers)
  // -------------------------------------------------------------------------
  function initMonaco() {
    return new Promise(function (resolve, reject) {
      var baseAbs = new URL('./monaco/', window.location.href).href;
      var workerMainAbs = new URL('./monaco/vs/base/worker/workerMain.js', window.location.href).href;

      window.MonacoEnvironment = {
        getWorkerUrl: function () {
          var code = 'self.MonacoEnvironment={baseUrl:' + JSON.stringify(baseAbs) + '};'
            + 'importScripts(' + JSON.stringify(workerMainAbs) + ');';
          return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        }
      };

      if (typeof window.require !== 'function') {
        reject(new Error('Monaco AMD loader missing'));
        return;
      }
      window.require.config({ paths: { vs: baseAbs + 'vs' } });
      window.require(['vs/editor/editor.main'], function () {
        state.monaco = window.monaco;
        state.monaco.editor.setTheme(state.theme === 'light' ? 'vs' : 'vs-dark');

        state.editor = state.monaco.editor.create(els.editorHost, {
          value: '',
          language: 'plaintext',
          automaticLayout: true,
          theme: state.theme === 'light' ? 'vs' : 'vs-dark',
          fontSize: 13,
          lineHeight: 20,
          fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace',
          minimap: { enabled: state.minimap },
          wordWrap: state.wordWrap ? 'on' : 'off',
          scrollBeyondLastLine: false,
          smoothScrolling: true,
          bracketPairColorization: { enabled: true },
          renderWhitespace: 'selection',
          tabSize: 2,
          padding: { top: 8, bottom: 8 }
        });

        state.diffEditor = state.monaco.editor.createDiffEditor(els.diffHost, {
          automaticLayout: true,
          theme: state.theme === 'light' ? 'vs' : 'vs-dark',
          fontSize: 13,
          lineHeight: 20,
          renderSideBySide: state.diffSideBySide,
          useInlineViewWhenSpaceIsLimited: true,
          originalEditable: false,
          readOnly: false,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          smoothScrolling: true
        });

        state.editor.onDidChangeCursorPosition(function (ev) {
          els.statusCursor.textContent = 'Ln ' + ev.position.lineNumber + ', Col ' + ev.position.column;
        });

        state.monaco.editor.onDidChangeMarkers(function () {
          refreshProblemsPanel();
        });

        // Monaco built-in keybindings
        state.editor.addCommand(state.monaco.KeyMod.CtrlCmd | state.monaco.KeyCode.KeyS, function () {
          saveActiveTab();
        });
        state.editor.addCommand(state.monaco.KeyMod.CtrlCmd | state.monaco.KeyCode.KeyP, function () {
          openPalette('files');
        });
        state.editor.addCommand(state.monaco.KeyMod.CtrlCmd | state.monaco.KeyCode.KeyL, function () {
          sendSelectionToAgent();
        });

        resolve(state.monaco);
      }, function (err) {
        reject(err || new Error('Failed to load Monaco'));
      });
    });
  }

  // -------------------------------------------------------------------------
  // 4. Workspaces & File Tree
  // -------------------------------------------------------------------------
  function loadWorkspaces() {
    return ideCall('roots', {}).then(function (res) {
      if (!res || !res.ok) {
        setStatus('Failed to list workspaces: ' + (res && res.error || 'unknown'));
        return;
      }
      state.workspaces = res.workspaces || [];
      els.workspaceSelect.innerHTML = '';
      if (!state.workspaces.length) {
        var opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No workspaces found';
        els.workspaceSelect.appendChild(opt);
        return;
      }
      var savedRoot = '';
      try { savedRoot = localStorage.getItem('ag_ide_root') || ''; } catch (_) {}
      var match = state.workspaces.find(function (w) { return w.path === savedRoot; });
      state.currentRoot = match ? match.path : state.workspaces[0].path;

      state.workspaces.forEach(function (w) {
        var o = document.createElement('option');
        o.value = w.path;
        o.textContent = w.name + (w.branch ? ' (' + w.branch + ')' : '');
        if (w.path === state.currentRoot) o.selected = true;
        els.workspaceSelect.appendChild(o);
      });
      return openWorkspace(state.currentRoot);
    });
  }

  function openWorkspace(rootPath) {
    if (!rootPath) return Promise.resolve();
    state.currentRoot = rootPath;
    state.expandedDirs = Object.create(null);
    state.flatFilesCache = [];
    try { localStorage.setItem('ag_ide_root', rootPath); } catch (_) {}
    setStatus('Loading workspace...');
    return Promise.all([
      refreshTree(),
      refreshGitStatus(),
      refreshFlatFiles()
    ]).then(function () {
      setStatus('Workspace ready');
    });
  }

  function refreshTree() {
    if (!state.currentRoot) return Promise.resolve();
    return ideCall('tree', { path: state.currentRoot, root: state.currentRoot, depth: 2, includeGit: true }).then(function (res) {
      if (!res || !res.ok) {
        els.fileTree.innerHTML = '<div class="ide-muted-meta">Error: ' + escapeHtml(res && res.error || 'cannot read dir') + '</div>';
        return;
      }
      els.fileTree.innerHTML = '';
      renderTreeNodes(res.entries || [], els.fileTree, 0);
    });
  }

  function fileIconFor(name, isDir, expanded) {
    if (isDir) return expanded ? '\u25BE' : '\u25B8';
    var ext = (name.split('.').pop() || '').toLowerCase();
    var map = {
      js: 'JS', mjs: 'JS', jsx: 'JS', ts: 'TS', tsx: 'TS', py: 'PY',
      java: 'JV', kt: 'KT', json: '{}', md: 'MD', html: '<>', css: '#',
      sh: '$_', yml: 'YM', yaml: 'YM', xml: '<>', gradle: 'GR'
    };
    return map[ext] || '\u2022';
  }

  function renderTreeNodes(nodes, container, depth) {
    nodes.forEach(function (node) {
      var wrap = document.createElement('div');
      var row = document.createElement('div');
      row.className = 'ide-tree-row';
      row.style.paddingLeft = (8 + depth * 14) + 'px';
      row.setAttribute('data-path', node.path);
      if (state.activeTabKey === 'file:' + node.path) {
        row.classList.add('selected');
      }

      var isExpanded = !!state.expandedDirs[node.path];
      var chev = document.createElement('span');
      chev.className = 'ide-tree-chevron';
      chev.textContent = node.isDir ? (isExpanded ? '\u25BE' : '\u25B8') : '';

      var icon = document.createElement('span');
      icon.className = 'ide-tree-icon';
      icon.textContent = node.isDir ? '\uD83D\uDCC1' : fileIconFor(node.name, false, false);
      if (!node.isDir) {
        icon.style.fontFamily = 'var(--font-mono)';
        icon.style.fontSize = '9.5px';
        icon.style.fontWeight = '700';
        icon.style.color = 'var(--accent)';
      }

      var label = document.createElement('span');
      label.className = 'ide-tree-name';
      label.textContent = node.name;
      label.title = node.relPath || node.path;

      row.appendChild(chev);
      row.appendChild(icon);
      row.appendChild(label);

      if (node.gitStatus) {
        var gs = document.createElement('span');
        gs.className = 'ide-tree-git ' + node.gitStatus.replace(/[^A-Za-z?]/g, '');
        gs.textContent = node.gitStatus;
        row.appendChild(gs);
      }

      var actions = document.createElement('span');
      actions.className = 'ide-tree-row-actions';
      var renBtn = document.createElement('button');
      renBtn.className = 'ide-tree-act';
      renBtn.title = 'Rename';
      renBtn.textContent = 'Ren';
      renBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        promptRename(node);
      });
      var delBtn = document.createElement('button');
      delBtn.className = 'ide-tree-act';
      delBtn.title = 'Delete';
      delBtn.textContent = '\u00D7';
      delBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        confirmDelete(node);
      });
      actions.appendChild(renBtn);
      actions.appendChild(delBtn);
      row.appendChild(actions);

      var childrenWrap = document.createElement('div');
      childrenWrap.style.display = isExpanded ? 'block' : 'none';

      row.addEventListener('click', function () {
        if (node.isDir) {
          var next = !state.expandedDirs[node.path];
          state.expandedDirs[node.path] = next;
          chev.textContent = next ? '\u25BE' : '\u25B8';
          childrenWrap.style.display = next ? 'block' : 'none';
          if (next && !childrenWrap.hasChildNodes()) {
            if (node.children && node.children.length) {
              renderTreeNodes(node.children, childrenWrap, depth + 1);
            } else {
              ideCall('tree', { path: node.path, root: state.currentRoot, depth: 2, includeGit: true }).then(function (sub) {
                if (sub && sub.ok) {
                  childrenWrap.innerHTML = '';
                  renderTreeNodes(sub.entries || [], childrenWrap, depth + 1);
                }
              });
            }
          }
        } else {
          openFile(node.path, node.relPath);
          if (window.innerWidth <= 680) {
            els.sidebar.classList.add('collapsed');
          }
        }
      });

      wrap.appendChild(row);
      if (node.isDir) {
        if (isExpanded && node.children && node.children.length) {
          renderTreeNodes(node.children, childrenWrap, depth + 1);
        }
        wrap.appendChild(childrenWrap);
      }
      container.appendChild(wrap);
    });
  }

  function refreshFlatFiles() {
    if (!state.currentRoot) return Promise.resolve();
    return ideCall('files', { root: state.currentRoot }).then(function (res) {
      if (res && res.ok) {
        state.flatFilesCache = res.files || [];
      }
    });
  }

  // -------------------------------------------------------------------------
  // 5. File Tabs, Editor & Diff Editor
  // -------------------------------------------------------------------------
  function openFile(filePath, relPath, jumpLine, jumpCol) {
    var key = 'file:' + filePath;
    var existing = state.tabs.find(function (t) { return t.key === key; });
    if (existing) {
      activateTab(key, jumpLine, jumpCol);
      return Promise.resolve(existing);
    }
    setStatus('Opening ' + (relPath || filePath) + '...');
    return ideCall('read', { path: filePath }).then(function (res) {
      if (!res || !res.ok) {
        setStatus('Open failed: ' + (res && res.error || 'unknown'));
        return null;
      }
      if (res.isBinary) {
        setStatus('Binary file cannot be edited as text: ' + res.name);
        return null;
      }
      if (res.tooLarge) {
        setStatus('File exceeds 2 MiB text editor limit: ' + res.name);
        return null;
      }
      var lang = res.language || 'plaintext';
      var uri = state.monaco.Uri.parse('file://' + encodeURI(res.path));
      var model = state.monaco.editor.getModel(uri);
      if (model) {
        model.setValue(res.content || '');
      } else {
        model = state.monaco.editor.createModel(res.content || '', lang, uri);
      }

      var tab = {
        key: key,
        path: res.path,
        relPath: relPath || toRelPath(res.path),
        name: res.name,
        language: lang,
        isDiff: false,
        model: model,
        savedContent: res.content || '',
        dirty: false
      };

      model.onDidChangeContent(function () {
        var nowDirty = model.getValue() !== tab.savedContent;
        if (nowDirty !== tab.dirty) {
          tab.dirty = nowDirty;
          renderTabs();
          syncSaveButton();
        }
      });

      state.tabs.push(tab);
      activateTab(key, jumpLine, jumpCol);
      setStatus('');
      return tab;
    });
  }

  function openDiffTab(relPath, staged) {
    if (!state.currentRoot || !relPath) return Promise.resolve();
    var key = 'diff:' + (staged ? 'staged:' : 'wt:') + relPath;
    var existing = state.tabs.find(function (t) { return t.key === key; });
    if (existing) {
      activateTab(key);
      return Promise.resolve(existing);
    }
    setStatus('Loading diff for ' + relPath + '...');
    return ideCall('git_diff', { root: state.currentRoot, relPath: relPath, staged: !!staged }).then(function (res) {
      if (!res || !res.ok) {
        setStatus('Diff failed: ' + (res && res.error || 'unknown'));
        return null;
      }
      var lang = res.language || 'plaintext';
      var origModel = state.monaco.editor.createModel(res.original || '', lang);
      var modModel = state.monaco.editor.createModel(res.modified || '', lang);

      var tab = {
        key: key,
        path: res.path,
        relPath: res.relPath,
        name: res.relPath.split('/').pop(),
        language: lang,
        isDiff: true,
        staged: !!staged,
        origModel: origModel,
        modModel: modModel,
        savedContent: res.modified || '',
        dirty: false
      };

      modModel.onDidChangeContent(function () {
        var nowDirty = modModel.getValue() !== tab.savedContent;
        if (nowDirty !== tab.dirty) {
          tab.dirty = nowDirty;
          renderTabs();
          syncSaveButton();
        }
      });

      state.tabs.push(tab);
      activateTab(key);
      setStatus('');
      return tab;
    });
  }

  function activateTab(key, jumpLine, jumpCol) {
    var tab = state.tabs.find(function (t) { return t.key === key; });
    state.activeTabKey = tab ? tab.key : '';
    renderTabs();
    highlightSelectedTreeRow();
    syncSaveButton();

    if (!tab) {
      els.welcome.style.display = 'flex';
      els.editorHost.style.display = 'none';
      els.diffHost.style.display = 'none';
      els.btnDiffInline.style.display = 'none';
      els.breadcrumbPath.textContent = 'Select a file from Explorer or press Ctrl+P';
      els.statusLang.textContent = 'plaintext';
      return;
    }

    els.welcome.style.display = 'none';
    els.breadcrumbPath.textContent = (tab.isDiff ? 'DIFF (HEAD \u2194 ' + (tab.staged ? 'Staged' : 'Working Tree') + ')  ' : '') + tab.relPath;
    els.statusLang.textContent = tab.language || 'plaintext';

    if (tab.isDiff) {
      els.editorHost.style.display = 'none';
      els.diffHost.style.display = 'block';
      els.btnDiffInline.style.display = 'inline-flex';
      els.btnDiffInline.textContent = state.diffSideBySide ? 'Side-by-Side' : 'Inline';
      state.diffEditor.setModel({ original: tab.origModel, modified: tab.modModel });
      state.diffEditor.updateOptions({ renderSideBySide: state.diffSideBySide, readOnly: !!tab.staged });
      state.diffEditor.layout();
    } else {
      els.diffHost.style.display = 'none';
      els.editorHost.style.display = 'block';
      els.btnDiffInline.style.display = 'none';
      state.editor.setModel(tab.model);
      state.editor.layout();
      if (jumpLine && jumpLine > 0) {
        var pos = { lineNumber: jumpLine, column: jumpCol || 1 };
        state.editor.setPosition(pos);
        state.editor.revealPositionInCenter(pos);
      }
      state.editor.focus();
    }
  }

  function closeTab(key) {
    var idx = state.tabs.findIndex(function (t) { return t.key === key; });
    if (idx < 0) return;
    var tab = state.tabs[idx];
    if (tab.isDiff) {
      if (state.activeTabKey === key) {
        state.diffEditor.setModel({ original: null, modified: null });
      }
      try { tab.origModel.dispose(); } catch (_) {}
      try { tab.modModel.dispose(); } catch (_) {}
    } else {
      try { tab.model.dispose(); } catch (_) {}
    }
    state.tabs.splice(idx, 1);
    if (state.activeTabKey === key) {
      var next = state.tabs[Math.min(idx, state.tabs.length - 1)];
      activateTab(next ? next.key : '');
    } else {
      renderTabs();
    }
  }

  function renderTabs() {
    els.tabsBar.innerHTML = '';
    state.tabs.forEach(function (tab) {
      var el = document.createElement('div');
      el.className = 'ide-tab' + (tab.key === state.activeTabKey ? ' active' : '');
      el.setAttribute('role', 'tab');
      el.title = tab.relPath;

      if (tab.isDiff) {
        var pill = document.createElement('span');
        pill.className = 'ide-tab-diff-pill';
        pill.textContent = 'DIFF';
        el.appendChild(pill);
      }

      var name = document.createElement('span');
      name.textContent = tab.name;
      el.appendChild(name);

      if (tab.dirty) {
        var dot = document.createElement('span');
        dot.className = 'ide-tab-dirty';
        dot.textContent = '\u25CF';
        el.appendChild(dot);
      }

      var closeBtn = document.createElement('button');
      closeBtn.className = 'ide-tab-close';
      closeBtn.textContent = '\u00D7';
      closeBtn.title = 'Close Tab';
      closeBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        closeTab(tab.key);
      });
      el.appendChild(closeBtn);

      el.addEventListener('click', function () { activateTab(tab.key); });
      els.tabsBar.appendChild(el);
    });
  }

  function syncSaveButton() {
    var tab = getActiveTab();
    els.btnSave.classList.toggle('dirty', !!(tab && tab.dirty));
  }

  function getActiveTab() {
    return state.tabs.find(function (t) { return t.key === state.activeTabKey; }) || null;
  }

  function saveActiveTab() {
    var tab = getActiveTab();
    if (!tab) return Promise.resolve();
    if (tab.isDiff && tab.staged) {
      setStatus('Staged diff view is read-only');
      return Promise.resolve();
    }
    var content = tab.isDiff ? tab.modModel.getValue() : tab.model.getValue();
    setStatus('Saving ' + tab.name + '...');
    return ideCall('write', { path: tab.path, content: content }).then(function (res) {
      if (!res || !res.ok) {
        setStatus('Save failed: ' + (res && res.error || 'unknown'));
        return;
      }
      tab.savedContent = content;
      tab.dirty = false;
      renderTabs();
      syncSaveButton();
      setStatus('Saved ' + tab.name + ' (' + res.size + ' B)');
      refreshGitStatus();
      refreshTree();
    });
  }

  function highlightSelectedTreeRow() {
    var rows = els.fileTree.querySelectorAll('.ide-tree-row');
    var tab = getActiveTab();
    var targetPath = tab ? tab.path : '';
    for (var i = 0; i < rows.length; i++) {
      rows[i].classList.toggle('selected', rows[i].getAttribute('data-path') === targetPath);
    }
  }

  // -------------------------------------------------------------------------
  // 6. Search, Git Source Control & Problems
  // -------------------------------------------------------------------------
  function runSearch() {
    var q = (els.searchInput.value || '').trim();
    if (!state.currentRoot || !q) {
      els.searchResults.innerHTML = '';
      els.searchMeta.textContent = '';
      return;
    }
    els.searchMeta.textContent = 'Searching...';
    ideCall('search', {
      root: state.currentRoot,
      query: q,
      caseSensitive: !!els.searchCase.checked,
      regex: !!els.searchRegex.checked,
      maxResults: 150
    }).then(function (res) {
      if (!res || !res.ok) {
        els.searchMeta.textContent = 'Error: ' + (res && res.error || 'search failed');
        return;
      }
      var hits = res.results || [];
      els.searchMeta.textContent = hits.length + ' match' + (hits.length === 1 ? '' : 'es') + (res.truncated ? ' (truncated)' : '');
      els.searchResults.innerHTML = '';
      hits.forEach(function (h) {
        var item = document.createElement('div');
        item.className = 'ide-list-item';
        item.innerHTML = '<div class="ide-list-row"><span class="ide-list-title">'
          + escapeHtml(h.relPath) + '</span><span class="ide-list-sub">:' + h.line + '</span></div>'
          + '<div class="ide-list-sub">' + escapeHtml(h.preview) + '</div>';
        item.addEventListener('click', function () {
          openFile(h.path, h.relPath, h.line, h.col);
          if (window.innerWidth <= 680) {
            els.sidebar.classList.add('collapsed');
          }
        });
        els.searchResults.appendChild(item);
      });
    });
  }

  function refreshGitStatus() {
    if (!state.currentRoot) return Promise.resolve();
    return ideCall('git_status', { root: state.currentRoot }).then(function (res) {
      state.gitStatus = res;
      if (!res || !res.ok || !res.isGit) {
        els.statusBranch.textContent = '\u2387 no git';
        els.gitBranchBar.textContent = 'Not a Git repository';
        els.gitBadge.style.display = 'none';
        els.gitChanges.innerHTML = '<div class="ide-muted-meta">Initialize or open a Git repository to view diffs and commits.</div>';
        els.gitLogList.innerHTML = '';
        return;
      }
      var branch = res.branch || 'HEAD';
      var staged = res.staged || [];
      var unstaged = res.unstaged || [];
      var untracked = res.untracked || [];
      var total = staged.length + unstaged.length + untracked.length;

      els.statusBranch.textContent = '\u2387 ' + branch + (total ? ' *' + total : '');
      els.gitBranchBar.textContent = 'Branch: ' + branch + ' (' + total + ' change' + (total === 1 ? '' : 's') + ')';
      els.gitBadge.style.display = total > 0 ? 'flex' : 'none';
      els.gitBadge.textContent = String(total);

      els.gitChanges.innerHTML = '';
      renderGitGroup('STAGED (' + staged.length + ')', staged, true);
      renderGitGroup('CHANGES (' + (unstaged.length + untracked.length) + ')', unstaged.concat(untracked), false);

      return ideCall('git_log', { root: state.currentRoot, limit: 15 }).then(function (logRes) {
        els.gitLogList.innerHTML = '';
        if (!logRes || !logRes.ok) return;
        (logRes.commits || []).forEach(function (c) {
          var el = document.createElement('div');
          el.className = 'ide-list-item';
          el.innerHTML = '<div class="ide-list-row"><span class="ide-list-title">'
            + escapeHtml(c.subject) + '</span><span class="ide-list-sub">' + escapeHtml(c.hash) + '</span></div>'
            + '<div class="ide-list-sub">' + escapeHtml(c.date + ' \u00B7 ' + c.author) + '</div>';
          els.gitLogList.appendChild(el);
        });
      });
    });
  }

  function renderGitGroup(heading, items, isStaged) {
    if (!items.length) return;
    var hdr = document.createElement('div');
    hdr.className = 'ide-sub-hdr';
    hdr.textContent = heading;
    els.gitChanges.appendChild(hdr);

    items.forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'ide-list-item';
      var top = document.createElement('div');
      top.className = 'ide-list-row';

      var title = document.createElement('span');
      title.className = 'ide-list-title';
      title.textContent = it.relPath;
      title.title = 'Click to open Diff';

      var btns = document.createElement('span');
      btns.style.display = 'inline-flex';
      btns.style.gap = '4px';
      btns.style.alignItems = 'center';

      var stBadge = document.createElement('span');
      stBadge.className = 'ide-tree-git ' + (it.status || 'M');
      stBadge.textContent = it.status || 'M';
      btns.appendChild(stBadge);

      var stageBtn = document.createElement('button');
      stageBtn.className = 'ide-mini-btn';
      stageBtn.textContent = isStaged ? '-' : '+';
      stageBtn.title = isStaged ? 'Unstage' : 'Stage';
      stageBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        ideCall(isStaged ? 'git_unstage' : 'git_stage', { root: state.currentRoot, relPath: it.relPath })
          .then(function () { refreshGitStatus(); refreshTree(); });
      });
      btns.appendChild(stageBtn);

      if (!isStaged && it.status !== '?') {
        var discBtn = document.createElement('button');
        discBtn.className = 'ide-mini-btn';
        discBtn.textContent = '\u21A9';
        discBtn.title = 'Discard Changes';
        discBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          ideCall('git_discard', { root: state.currentRoot, relPath: it.relPath })
            .then(function () { refreshGitStatus(); refreshTree(); setStatus('Discarded ' + it.relPath); });
        });
        btns.appendChild(discBtn);
      }

      top.appendChild(title);
      top.appendChild(btns);
      row.appendChild(top);
      row.addEventListener('click', function () {
        openDiffTab(it.relPath, isStaged);
        if (window.innerWidth <= 680) {
          els.sidebar.classList.add('collapsed');
        }
      });
      els.gitChanges.appendChild(row);
    });
  }

  function refreshProblemsPanel() {
    if (!state.monaco) return;
    var markers = state.monaco.editor.getModelMarkers({}) || [];
    var errs = 0;
    var warns = 0;
    markers.forEach(function (m) {
      if (m.severity === state.monaco.MarkerSeverity.Error) errs++;
      else if (m.severity === state.monaco.MarkerSeverity.Warning) warns++;
    });
    els.statusProblems.textContent = '\u2715 ' + errs + '  \u26A0 ' + warns;
    els.problemsBadge.style.display = errs > 0 ? 'flex' : 'none';
    els.problemsBadge.textContent = String(errs);

    els.problemsList.innerHTML = '';
    if (!markers.length) {
      els.problemsList.innerHTML = '<div class="ide-muted-meta">No diagnostics detected in open editors.</div>';
      return;
    }
    markers.slice(0, 100).forEach(function (m) {
      var item = document.createElement('div');
      item.className = 'ide-list-item';
      var isErr = m.severity === state.monaco.MarkerSeverity.Error;
      var filePath = m.resource ? decodeURI(m.resource.path) : '';
      item.innerHTML = '<div class="ide-list-row"><span class="ide-list-title" style="color:'
        + (isErr ? 'var(--err)' : 'var(--warn)') + '">' + escapeHtml(m.message)
        + '</span><span class="ide-list-sub">Ln ' + m.startLineNumber + '</span></div>'
        + '<div class="ide-list-sub">' + escapeHtml(toRelPath(filePath)) + '</div>';
      item.addEventListener('click', function () {
        if (filePath) openFile(filePath, toRelPath(filePath), m.startLineNumber, m.startColumn);
      });
      els.problemsList.appendChild(item);
    });
  }

  // -------------------------------------------------------------------------
  // 7. Ask Antigravity Agent Bridge (Send File / Selection to Chat)
  // -------------------------------------------------------------------------
  function sendSelectionToAgent() {
    var tab = getActiveTab();
    if (!tab) {
      setStatus('Open a file first to send context to Agent');
      return;
    }
    var editorInst = tab.isDiff ? state.diffEditor.getModifiedEditor() : state.editor;
    var sel = editorInst ? editorInst.getSelection() : null;
    var model = editorInst ? editorInst.getModel() : null;
    var ref = '@' + tab.path;
    var snippet = '';
    if (sel && !sel.isEmpty() && model) {
      ref += '#L' + sel.startLineNumber + '-L' + sel.endLineNumber;
      snippet = model.getValueInRange(sel);
      if (snippet.length > 1500) snippet = snippet.slice(0, 1500) + '\n...';
    }
    var text = snippet
      ? ('Review ' + ref + ':\n```' + (tab.language || '') + '\n' + snippet + '\n```\n')
      : ('Look at ' + ref + ' ');

    try {
      window.parent.postMessage({
        type: 'ag-ide-send-to-chat',
        text: text,
        path: tab.path,
        relPath: tab.relPath
      }, window.location.origin);
      setStatus('Sent ' + tab.name + ' to Antigravity Chat');
    } catch (_) {
      setStatus('Copied reference: ' + ref);
    }
  }

  // -------------------------------------------------------------------------
  // 8. Quick Open (Ctrl+P) & Command Palette (Ctrl+Shift+P)
  // -------------------------------------------------------------------------
  function getCommandsList() {
    return [
      { id: 'save', label: 'File: Save Active File', hint: 'Ctrl+S', run: saveActiveTab },
      { id: 'diff', label: 'Git: Toggle Diff for Active File', hint: '', run: toggleDiffForActive },
      { id: 'diff-mode', label: 'Diff: Toggle Side-by-Side / Inline', hint: '', run: toggleDiffSideBySide },
      { id: 'agent', label: 'Antigravity: Send Selection to Agent Chat', hint: 'Ctrl+L', run: sendSelectionToAgent },
      { id: 'new-file', label: 'File: New File in Workspace', hint: '', run: function () { promptCreate(false); } },
      { id: 'new-dir', label: 'File: New Folder in Workspace', hint: '', run: function () { promptCreate(true); } },
      { id: 'wrap', label: 'View: Toggle Word Wrap', hint: '', run: toggleWordWrap },
      { id: 'minimap', label: 'View: Toggle Minimap', hint: '', run: toggleMinimap },
      { id: 'theme', label: 'Theme: Toggle Dark / Light', hint: '', run: function () { applyTheme(state.theme === 'dark' ? 'light' : 'dark'); } },
      { id: 'search', label: 'Search: Find in Workspace', hint: 'Ctrl+Shift+F', run: function () { switchView('search'); els.searchInput.focus(); } },
      { id: 'git', label: 'Git: Open Source Control', hint: '', run: function () { switchView('git'); refreshGitStatus(); } },
      { id: 'refresh', label: 'Workspace: Refresh Files & Git', hint: '', run: function () { refreshTree(); refreshGitStatus(); refreshFlatFiles(); } }
    ];
  }

  function openPalette(mode) {
    state.paletteMode = mode || 'files';
    els.paletteBackdrop.style.display = 'flex';
    els.paletteInput.value = mode === 'commands' ? '>' : '';
    els.paletteInput.focus();
    renderPalette();
  }

  function closePalette() {
    els.paletteBackdrop.style.display = 'none';
  }

  function renderPalette() {
    var raw = els.paletteInput.value || '';
    var isCmd = raw.startsWith('>');
    var q = (isCmd ? raw.slice(1) : raw).trim().toLowerCase();
    var items = [];

    if (isCmd) {
      items = getCommandsList().filter(function (c) {
        return !q || c.label.toLowerCase().indexOf(q) >= 0;
      }).map(function (c) {
        return { label: c.label, sub: c.hint, run: c.run };
      });
    } else {
      items = state.flatFilesCache.filter(function (f) {
        return !q || f.relPath.toLowerCase().indexOf(q) >= 0;
      }).slice(0, 60).map(function (f) {
        return {
          label: f.name,
          sub: f.relPath,
          run: function () { openFile(f.path, f.relPath); }
        };
      });
    }

    state.paletteItems = items;
    state.paletteSelected = 0;
    els.paletteList.innerHTML = '';
    if (!items.length) {
      els.paletteList.innerHTML = '<div class="ide-muted-meta" style="padding:12px 14px">No matching items</div>';
      return;
    }
    items.forEach(function (it, idx) {
      var row = document.createElement('div');
      row.className = 'ide-palette-item' + (idx === 0 ? ' selected' : '');
      row.innerHTML = '<span class="ide-list-title">' + escapeHtml(it.label)
        + '</span><span class="ide-list-sub">' + escapeHtml(it.sub || '') + '</span>';
      row.addEventListener('click', function () {
        closePalette();
        it.run();
      });
      els.paletteList.appendChild(row);
    });
  }

  // -------------------------------------------------------------------------
  // 9. Create / Rename / Delete Prompt Modal
  // -------------------------------------------------------------------------
  var promptCallback = null;
  function openPrompt(title, defaultVal, cb) {
    els.promptTitle.textContent = title;
    els.promptInput.value = defaultVal || '';
    promptCallback = cb;
    els.promptBackdrop.style.display = 'flex';
    els.promptInput.focus();
    els.promptInput.select();
  }
  function closePrompt() {
    els.promptBackdrop.style.display = 'none';
    promptCallback = null;
  }

  function promptCreate(isDir) {
    if (!state.currentRoot) return;
    openPrompt(isDir ? 'New Folder (relative path)' : 'New File (relative path)', '', function (val) {
      var rel = val.trim().replace(/^\/+/, '');
      if (!rel) return;
      var full = state.currentRoot + '/' + rel;
      ideCall('create', { path: full, isDir: !!isDir, content: '' }).then(function (res) {
        if (!res || !res.ok) {
          setStatus('Create failed: ' + (res && res.error || 'unknown'));
          return;
        }
        refreshTree();
        refreshFlatFiles();
        refreshGitStatus();
        if (!isDir) openFile(res.path, rel);
      });
    });
  }

  function promptRename(node) {
    openPrompt('Rename ' + node.name, node.relPath, function (val) {
      var rel = val.trim().replace(/^\/+/, '');
      if (!rel || rel === node.relPath) return;
      var dst = state.currentRoot + '/' + rel;
      ideCall('rename', { from: node.path, to: dst }).then(function (res) {
        if (!res || !res.ok) {
          setStatus('Rename failed: ' + (res && res.error || 'unknown'));
          return;
        }
        closeTab('file:' + node.path);
        refreshTree();
        refreshFlatFiles();
        refreshGitStatus();
        setStatus('Renamed to ' + rel);
      });
    });
  }

  function confirmDelete(node) {
    openPrompt('Type DELETE to remove ' + node.relPath, '', function (val) {
      if (val.trim() !== 'DELETE') {
        setStatus('Delete cancelled');
        return;
      }
      ideCall('delete', { path: node.path }).then(function (res) {
        if (!res || !res.ok) {
          setStatus('Delete failed: ' + (res && res.error || 'unknown'));
          return;
        }
        closeTab('file:' + node.path);
        refreshTree();
        refreshFlatFiles();
        refreshGitStatus();
        setStatus('Deleted ' + node.name);
      });
    });
  }

  // -------------------------------------------------------------------------
  // 10. View Controls & Event Wiring
  // -------------------------------------------------------------------------
  function switchView(viewName) {
    els.sidebar.classList.remove('collapsed');
    var btns = document.querySelectorAll('.ide-act-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].getAttribute('data-view') === viewName);
    }
    var views = document.querySelectorAll('.ide-view');
    for (var j = 0; j < views.length; j++) {
      views[j].classList.toggle('active', views[j].id === 'view-' + viewName);
    }
  }

  function toggleDiffForActive() {
    var tab = getActiveTab();
    if (!tab) {
      switchView('git');
      return;
    }
    if (tab.isDiff) {
      openFile(tab.path, tab.relPath);
    } else {
      openDiffTab(tab.relPath, false);
    }
  }

  function toggleDiffSideBySide() {
    state.diffSideBySide = !state.diffSideBySide;
    els.btnDiffInline.textContent = state.diffSideBySide ? 'Side-by-Side' : 'Inline';
    if (state.diffEditor) {
      state.diffEditor.updateOptions({ renderSideBySide: state.diffSideBySide });
    }
  }

  function toggleWordWrap() {
    state.wordWrap = !state.wordWrap;
    if (state.editor) state.editor.updateOptions({ wordWrap: state.wordWrap ? 'on' : 'off' });
    setStatus('Word wrap: ' + (state.wordWrap ? 'ON' : 'OFF'));
  }

  function toggleMinimap() {
    state.minimap = !state.minimap;
    if (state.editor) state.editor.updateOptions({ minimap: { enabled: state.minimap } });
    setStatus('Minimap: ' + (state.minimap ? 'ON' : 'OFF'));
  }

  function toRelPath(fullPath) {
    if (!fullPath) return '';
    if (state.currentRoot && fullPath.indexOf(state.currentRoot + '/') === 0) {
      return fullPath.slice(state.currentRoot.length + 1);
    }
    return fullPath.split('/').pop();
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function wireEvents() {
    $('btn-toggle-sidebar').addEventListener('click', function () {
      els.sidebar.classList.toggle('collapsed');
      if (state.editor) state.editor.layout();
      if (state.diffEditor) state.diffEditor.layout();
    });
    els.workspaceSelect.addEventListener('change', function () {
      openWorkspace(els.workspaceSelect.value);
    });
    $('btn-quick-open').addEventListener('click', function () { openPalette('files'); });
    $('welcome-quick-open').addEventListener('click', function () { openPalette('files'); });
    $('welcome-git-btn').addEventListener('click', function () { switchView('git'); refreshGitStatus(); });
    $('btn-cmd-palette').addEventListener('click', function () { openPalette('commands'); });
    $('btn-toggle-diff').addEventListener('click', toggleDiffForActive);
    $('btn-save').addEventListener('click', saveActiveTab);
    $('btn-ask-agent').addEventListener('click', sendSelectionToAgent);
    $('btn-close-ide').addEventListener('click', function () {
      try { window.parent.postMessage({ type: 'ag-ide-close' }, window.location.origin); } catch (_) {}
    });

    $('btn-new-file').addEventListener('click', function () { promptCreate(false); });
    $('btn-new-folder').addEventListener('click', function () { promptCreate(true); });
    $('btn-refresh-tree').addEventListener('click', function () { refreshTree(); refreshGitStatus(); refreshFlatFiles(); });
    $('btn-git-refresh').addEventListener('click', refreshGitStatus);
    $('btn-git-stage-all').addEventListener('click', function () {
      ideCall('git_stage', { root: state.currentRoot }).then(function () { refreshGitStatus(); refreshTree(); });
    });
    $('btn-git-commit').addEventListener('click', function () {
      var msg = (els.gitCommitMsg.value || '').trim();
      if (!msg) { setStatus('Enter a commit message first'); return; }
      ideCall('git_commit', { root: state.currentRoot, message: msg }).then(function (res) {
        if (!res || !res.ok) {
          setStatus('Commit failed: ' + (res && res.error || 'unknown'));
          return;
        }
        els.gitCommitMsg.value = '';
        setStatus('Committed cleanly');
        refreshGitStatus();
        refreshTree();
      });
    });

    $('btn-run-search').addEventListener('click', runSearch);
    els.searchInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') runSearch();
    });
    els.btnDiffInline.addEventListener('click', toggleDiffSideBySide);
    els.btnWordWrap.addEventListener('click', toggleWordWrap);
    els.btnMinimap.addEventListener('click', toggleMinimap);
    els.statusProblems.addEventListener('click', function () { switchView('problems'); });
    els.statusBranch.addEventListener('click', function () { switchView('git'); refreshGitStatus(); });

    var actBtns = document.querySelectorAll('.ide-act-btn');
    for (var i = 0; i < actBtns.length; i++) {
      actBtns[i].addEventListener('click', function (ev) {
        var v = ev.currentTarget.getAttribute('data-view');
        switchView(v);
        if (v === 'git') refreshGitStatus();
        if (v === 'problems') refreshProblemsPanel();
        if (v === 'search') els.searchInput.focus();
      });
    }

    // Palette events
    els.paletteBackdrop.addEventListener('click', function (ev) {
      if (ev.target === els.paletteBackdrop) closePalette();
    });
    els.paletteInput.addEventListener('input', renderPalette);
    els.paletteInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { closePalette(); return; }
      if (ev.key === 'ArrowDown' && state.paletteItems.length) {
        ev.preventDefault();
        state.paletteSelected = (state.paletteSelected + 1) % state.paletteItems.length;
        updatePaletteHighlight();
      } else if (ev.key === 'ArrowUp' && state.paletteItems.length) {
        ev.preventDefault();
        state.paletteSelected = (state.paletteSelected - 1 + state.paletteItems.length) % state.paletteItems.length;
        updatePaletteHighlight();
      } else if (ev.key === 'Enter' && state.paletteItems[state.paletteSelected]) {
        ev.preventDefault();
        var item = state.paletteItems[state.paletteSelected];
        closePalette();
        item.run();
      }
    });

    // Prompt modal events
    els.promptCancel.addEventListener('click', closePrompt);
    els.promptBackdrop.addEventListener('click', function (ev) {
      if (ev.target === els.promptBackdrop) closePrompt();
    });
    els.promptOk.addEventListener('click', function () {
      var cb = promptCallback;
      var val = els.promptInput.value;
      closePrompt();
      if (cb) cb(val);
    });
    els.promptInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') closePrompt();
      if (ev.key === 'Enter') els.promptOk.click();
    });

    // Sidebar splitter drag
    var splitter = $('sidebar-splitter');
    var dragging = false;
    splitter.addEventListener('pointerdown', function (ev) {
      dragging = true;
      splitter.setPointerCapture(ev.pointerId);
    });
    splitter.addEventListener('pointermove', function (ev) {
      if (!dragging) return;
      var w = Math.max(170, Math.min(460, ev.clientX - 42));
      els.sidebar.style.width = w + 'px';
      els.sidebar.style.flex = '0 0 ' + w + 'px';
    });
    splitter.addEventListener('pointerup', function () { dragging = false; });

    // Global keyboard shortcuts
    window.addEventListener('keydown', function (ev) {
      var mod = ev.ctrlKey || ev.metaKey;
      if (mod && !ev.shiftKey && ev.key.toLowerCase() === 'p') {
        ev.preventDefault(); openPalette('files');
      } else if (mod && ev.shiftKey && ev.key.toLowerCase() === 'p') {
        ev.preventDefault(); openPalette('commands');
      } else if (mod && ev.shiftKey && ev.key.toLowerCase() === 'f') {
        ev.preventDefault(); switchView('search'); els.searchInput.focus();
      } else if (mod && !ev.shiftKey && ev.key.toLowerCase() === 'b') {
        ev.preventDefault(); $('btn-toggle-sidebar').click();
      } else if (mod && !ev.shiftKey && ev.key.toLowerCase() === 's') {
        ev.preventDefault(); saveActiveTab();
      } else if (mod && !ev.shiftKey && ev.key.toLowerCase() === 'l') {
        ev.preventDefault(); sendSelectionToAgent();
      }
    });

    // Listen for theme/open-file messages from parent Antigravity WebView
    window.addEventListener('message', function (ev) {
      if (ev.origin !== window.location.origin || !ev.data) return;
      if (ev.data.type === 'ag-ide-theme') {
        applyTheme(ev.data.theme);
      } else if (ev.data.type === 'ag-ide-open-file' && ev.data.path) {
        openFile(ev.data.path, toRelPath(ev.data.path), ev.data.line, ev.data.col);
      }
    });
  }

  function updatePaletteHighlight() {
    var nodes = els.paletteList.querySelectorAll('.ide-palette-item');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].classList.toggle('selected', i === state.paletteSelected);
    }
  }

  // Expose probe for automated E2E tests
  window.__agIdeApp = {
    openFile: openFile,
    openDiffTab: openDiffTab,
    saveActiveTab: saveActiveTab,
    openPalette: openPalette,
    switchView: switchView,
    sendSelectionToAgent: sendSelectionToAgent,
    getState: function () {
      return {
        monacoReady: !!state.monaco,
        currentRoot: state.currentRoot,
        workspaceCount: state.workspaces.length,
        tabCount: state.tabs.length,
        activeTabKey: state.activeTabKey,
        flatFilesCount: state.flatFilesCache.length
      };
    }
  };

  wireEvents();
  initMonaco()
    .then(function () {
      return loadWorkspaces();
    })
    .catch(function (err) {
      setStatus('IDE init error: ' + (err && err.message ? err.message : String(err)));
    });
})();
