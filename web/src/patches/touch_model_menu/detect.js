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
