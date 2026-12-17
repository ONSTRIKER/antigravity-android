(function(){
/**
 * patches/touch_model_menu/config.js - config, guard and bundle scope.
 *
 * First fragment: if the patch already installed, exit the whole IIFE.
 */
'use strict';

if (window.__agTouchModelMenu && window.__agTouchModelMenu.__installed) {
  return;
}

var CONFIG = {
  // selectors
  trigger: '[data-testid="model-selector-trigger"]',
  panel: '[data-testid="model-selector-panel"]',
  effortGroup: '[data-testid="model-selector-effort-group"]',
  effortOption: '[data-testid="model-selector-effort-option"]',
  modelItem: '[data-testid="model-selector-item"]',
  agentSubmenu: '[data-testid="agent-selector-submenu"]',
  agentOption: '[data-testid="agent-selector-option"]',
  agentChip: '[data-testid="selected-agent-chip"]',
  menuItemRole: '[role="menuitem"]',
  // observer root
  root: '#root',
  // behaviour
  fallbackDelayMs: 70,
  retryDelayMs: 260,
  maxWaitMs: 600,
  reopenGuardMs: 400,
  tapSwallowMs: 1000
};

/**
 * patches/touch_model_menu/state.js - mutable patch state.
 */
var state = {
  installed: false,
  hasTouch: false,
  lastPointerType: '',
  rows: 0,
  groups: 0,
  lastOpenAt: 0,
  lastOpenRow: null,
  opens: 0,
  observer: null,
  scanTimer: 0,
  cancelPendingOpen: null
};

/**
 * patches/touch_model_menu/detect.js - input and submenu detection.
 */
function detectTouch() {
  try {
    if (navigator.maxTouchPoints > 0) return true;
    if ('ontouchstart' in window) return true;
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
    if (window.matchMedia && window.matchMedia('(any-pointer: coarse)').matches) return true;
  } catch (_) { /* ignore */ }
  return false;
}

function optionsOpen(optionSelector, row) {
  try {
    if (row && row.getAttribute) {
      var expanded = row.getAttribute('aria-expanded');
      if (expanded === 'false') return false;
      if (expanded === 'true') return true;
    }
    var sel = optionSelector || CONFIG.effortOption;
    return document.querySelectorAll(sel).length > 0;
  } catch (_) {
    return false;
  }
}

function focusQuietly(el) {
  try { el.focus({ preventScroll: true }); } catch (_) {}
}

/**
 * patches/touch_model_menu/synth.js - synthetic pointer/mouse/key sequences.
 */
function dispatchPointerSequence(el) {
  var rect;
  try { rect = el.getBoundingClientRect(); } catch (_) { rect = null; }
  var cx = rect ? rect.left + rect.width / 2 : 0;
  var cy = rect ? rect.top + rect.height / 2 : 0;

  var pointerInit = {
    bubbles: true, cancelable: true, composed: true,
    clientX: cx, clientY: cy, pointerId: 1, pointerType: 'touch',
    isPrimary: true, button: 0, buttons: 0
  };
  var mouseInit = {
    bubbles: true, cancelable: true, composed: true,
    clientX: cx, clientY: cy, button: 0, buttons: 0
  };

  function fire(make) {
    try {
      var ev = make();
      ev.__agTouchSynthetic = true;
      el.dispatchEvent(ev);
    } catch (_) { /* PointerEvent may be unavailable */ }
  }

  fire(function () { return new PointerEvent('pointerover', pointerInit); });
  fire(function () { return new PointerEvent('pointerenter', pointerInit); });
  fire(function () { return new PointerEvent('pointermove', pointerInit); });
  fire(function () { return new MouseEvent('mouseover', mouseInit); });
  fire(function () { return new MouseEvent('mouseenter', mouseInit); });
  fire(function () { return new MouseEvent('mousemove', mouseInit); });
}

function arrowRight(el) {
  try {
    var ev = new KeyboardEvent('keydown', {
      key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, which: 39,
      bubbles: true, cancelable: true, composed: true
    });
    ev.__agTouchSynthetic = true;
    el.dispatchEvent(ev);
  } catch (_) {}
}

/**
 * patches/touch_model_menu/open.js - open the effort submenu on tap.
 *
 * Uses a bounded MutationObserver so submenu opening reacts immediately when
 * Base UI mounts/focuses elements under variable CPU load, while keeping
 * bounded fallback timers as a safety net.
 */
function isRowReadyForKey(row) {
  if (!row || !row.isConnected) return false;
  try {
    if (document.activeElement === row) return true;
    if (row.hasAttribute('data-highlighted')) return true;
    if (row.getAttribute('aria-expanded') === 'true') return true;
    if (row.getAttribute('tabindex') === '0') return true;
  } catch (_) {}
  return false;
}

function openSubmenu(row, optionSelector) {
  var now = Date.now();
  if (state.lastOpenRow === row && now - state.lastOpenAt < CONFIG.reopenGuardMs) return;
  state.lastOpenRow = row;
  state.lastOpenAt = now;
  state.opens++;

  function isOpen() {
    return optionsOpen(optionSelector, row);
  }

  if (typeof state.cancelPendingOpen === 'function') {
    state.cancelPendingOpen();
  }

  focusQuietly(row);
  dispatchPointerSequence(row);

  if (isOpen()) return;

  var done = false;
  var observer = null;
  var timers = [];
  var arrowSentOnMutation = false;

  function cleanup() {
    if (done) return;
    done = true;
    if (observer) {
      try { observer.disconnect(); } catch (_) {}
      observer = null;
    }
    for (var i = 0; i < timers.length; i++) {
      clearTimeout(timers[i]);
    }
    timers.length = 0;
    if (row) {
      try { row.removeEventListener('focus', onFocus, true); } catch (_) {}
    }
    if (state.cancelPendingOpen === cleanup) {
      state.cancelPendingOpen = null;
    }
  }

  function tryArrow() {
    if (done) return;
    if (isOpen()) {
      cleanup();
      return;
    }
    if (!row || !row.isConnected) {
      cleanup();
      return;
    }
    focusQuietly(row);
    arrowRight(row);
  }

  function onFocus() {
    if (done) return;
    if (isOpen()) {
      cleanup();
      return;
    }
    if (!arrowSentOnMutation) {
      arrowSentOnMutation = true;
      arrowRight(row);
    }
  }

  state.cancelPendingOpen = cleanup;

  if (row) {
    try { row.addEventListener('focus', onFocus, true); } catch (_) {}
  }

  if (window.MutationObserver) {
    var observeRoot = document.body || document.documentElement;
    if (observeRoot) {
      try {
        observer = new MutationObserver(function () {
          if (done) return;
          if (isOpen()) {
            cleanup();
            return;
          }
          if (!row || !row.isConnected) {
            cleanup();
            return;
          }
          if (!arrowSentOnMutation && isRowReadyForKey(row)) {
            arrowSentOnMutation = true;
            arrowRight(row);
          }
        });
        observer.observe(observeRoot, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['data-highlighted', 'data-popup-open', 'aria-expanded', 'tabindex']
        });
      } catch (_) {
        observer = null;
      }
    }
  }

  // Bounded fallback timers as a safety net when no DOM mutation precedes key open.
  timers.push(setTimeout(tryArrow, CONFIG.fallbackDelayMs));
  timers.push(setTimeout(tryArrow, CONFIG.retryDelayMs));
  timers.push(setTimeout(cleanup, CONFIG.maxWaitMs || 600));
}

/**
 * patches/touch_model_menu/register.js - capture-phase row & agent picker handlers.
 */
function installPointerTracker() {
  if (state.pointerTrackerInstalled) return;
  state.pointerTrackerInstalled = true;
  var track = function (ev) {
    if (!ev || ev.__agTouchSynthetic) return;
    if (typeof ev.pointerType === 'string' && ev.pointerType) {
      state.lastPointerType = ev.pointerType;
    }
  };
  try {
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('pointermove', track, true);
  } catch (_) {}
}

function isMouseEvent(event) {
  if (!event) return false;
  if (typeof event.pointerType === 'string' && event.pointerType) {
    return event.pointerType === 'mouse';
  }
  return state.lastPointerType === 'mouse';
}

function makeHandler(row) {
  return function (event) {
    if (event.__agTouchSynthetic) return;
    if (typeof event.button === 'number' && event.button !== 0) return;
    // Hardware mouse clicks on hybrid touchscreen laptops (e.g. Lenovo AI Mouse)
    // must pass straight through to React so clicking a Gemini model selects it!
    if (isMouseEvent(event) || !state.hasTouch) {
      row.__agTouchOpeningGesture = false;
      return;
    }
    var type = event.type;
    var now = Date.now();
    // A new pointerdown always starts a new gesture; clear any stale swallow flag.
    if (type === 'pointerdown') {
      row.__agTouchOpeningGesture = false;
    } else if (row.__agTouchOpeningGesture && (now - (row.__agTouchOpeningAt || 0) < CONFIG.tapSwallowMs)) {
      // Suppress the trailing mousedown/click from the same first tap that
      // expanded the row on pointerdown so it does not select the default model.
      if (type === 'click') {
        row.__agTouchOpeningGesture = false;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return;
    } else {
      row.__agTouchOpeningGesture = false;
    }
    // On touch, once this row's effort submenu is already expanded, let a second
    // tap pass through to select the model instead of swallowing taps forever.
    try {
      if (row.getAttribute('aria-expanded') === 'true') return;
    } catch (_) {}
    // Cancel the select-default on first finger tap so the effort submenu opens.
    if (type === 'pointerdown' || type === 'mousedown') {
      row.__agTouchOpeningGesture = true;
      row.__agTouchOpeningAt = now;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    openSubmenu(row, CONFIG.effortOption);
  };
}

function registerRow(row) {
  if (!row || row.__agTouchManaged) return false;
  row.__agTouchManaged = true;
  var handler = makeHandler(row);
  row.addEventListener('pointerdown', handler, true);
  row.addEventListener('mousedown', handler, true);
  row.addEventListener('click', handler, true);
  state.rows++;
  return true;
}

function registerAgentSubmenu(el) {
  if (!el || el.__agAgentSubmenuManaged) return false;
  el.__agAgentSubmenuManaged = true;
  el.addEventListener('click', function (event) {
    if (event.__agTouchSynthetic) return;
    if (typeof event.button === 'number' && event.button !== 0) return;
    try {
      if (el.getAttribute('aria-expanded') === 'true') return;
    } catch (_) {}
    openSubmenu(el, CONFIG.agentOption);
  }, false);
  return true;
}

function registerAgentChip(chip) {
  if (!chip || chip.__agAgentChipManaged) return false;
  chip.__agAgentChipManaged = true;
  try { chip.style.cursor = 'pointer'; } catch (_) {}
  chip.addEventListener('click', function (event) {
    if (event.__agTouchSynthetic) return;
    var root = (chip.closest && chip.closest('[data-agent-composer-root], [data-testid="input-box-bottom-toolbar"]')) || document;
    var trigger = root.querySelector ? root.querySelector(CONFIG.trigger) : null;
    if (!trigger && document.querySelector) trigger = document.querySelector(CONFIG.trigger);
    if (!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      var md = new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1 });
      md.__agTouchSynthetic = true;
      trigger.dispatchEvent(md);
      var mu = new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 0 });
      mu.__agTouchSynthetic = true;
      trigger.dispatchEvent(mu);
    } catch (_) {
      try { trigger.click(); } catch (_2) {}
    }
  }, false);
  return true;
}

/**
 * patches/touch_model_menu/scan.js - debounced DOM scan for effort groups.
 */

// Trailing debounce: DOM mutates constantly while a reply streams. A rAF scan
// would run at screen refresh (60-120 Hz); coalesce to one pass.
var SCAN_DEBOUNCE_MS = 180;

function scan() {
  var groups = [];
  try {
    groups = document.querySelectorAll(CONFIG.effortGroup);
  } catch (_) {
    groups = [];
  }
  state.groups = groups.length;
  for (var i = 0; i < groups.length; i++) {
    var group = groups[i];
    var row = (group.closest && group.closest(CONFIG.menuItemRole)) || group.parentElement || group;
    registerRow(row);
  }

  try {
    var agentRows = document.querySelectorAll(CONFIG.agentSubmenu);
    for (var j = 0; j < agentRows.length; j++) {
      registerAgentSubmenu(agentRows[j]);
    }
  } catch (_) {}

  try {
    var chips = document.querySelectorAll(CONFIG.agentChip);
    for (var k = 0; k < chips.length; k++) {
      registerAgentChip(chips[k]);
    }
  } catch (_) {}
}

function scheduleScan() {
  if (state.scanTimer) return;
  state.scanTimer = setTimeout(function () {
    state.scanTimer = 0;
    scan();
  }, SCAN_DEBOUNCE_MS);
}

/**
 * patches/touch_model_menu/install.js - arm the observer on touch devices.
 */
function install() {
  if (state.installed) return;
  state.hasTouch = detectTouch();
  state.installed = true;

  installPointerTracker();
  scan();

  var root = document.body || document.documentElement;
  if (window.MutationObserver && root) {
    state.observer = new MutationObserver(scheduleScan);
    state.observer.observe(root, { childList: true, subtree: true });
  }
  console.log('[agTouchModelMenu] active (hasTouch=' + state.hasTouch + ', rows=' + state.rows + ').');
}

/**
 * patches/touch_model_menu/public-api.js - expose probe and start.
 */
window.__agTouchModelMenu = {
  __installed: true,
  config: CONFIG,
  probe: function () {
    var groups = 0;
    var options = 0;
    try { groups = document.querySelectorAll(CONFIG.effortGroup).length; } catch (_) {}
    try { options = document.querySelectorAll(CONFIG.effortOption).length; } catch (_) {}
    return {
      installed: state.installed,
      hasTouch: state.hasTouch,
      rows: state.rows,
      groups: groups,
      options: options,
      submenuOpen: options > 0,
      opens: state.opens
    };
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', install);
} else {
  install();
}


})();
