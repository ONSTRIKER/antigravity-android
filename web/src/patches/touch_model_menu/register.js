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
