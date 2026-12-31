// Spatial D-pad navigation. Every element with class "focusable" inside the top
// layer is a candidate; arrows pick the nearest one in that direction. An element
// with data-group remembers its last focused child, so leaving a row and coming
// back lands where you were.

const layers = [];
const listeners = [];
let current = null;

export function pushLayer(layer) {
  layer.prevFocus = current;
  layers.push(layer);
}

export function popLayer(layer) {
  const i = layers.indexOf(layer);
  if (i < 0) return;
  layers.splice(i, 1);
  const prev = layer.prevFocus;
  if (prev && prev.isConnected && visible(prev)) focus(prev, { noScroll: true });
  else if (topLayer()) focusFirst(topLayer().el);
}

export function topLayer() {
  return layers[layers.length - 1];
}

export function currentFocus() {
  return current;
}

export function onFocusChange(fn) {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function visible(el) {
  return el.offsetParent !== null && !el.classList.contains('disabled');
}

function focusables(root) {
  return Array.prototype.filter.call(root.querySelectorAll('.focusable'), visible);
}

function groupsOf(el, stop) {
  const out = [];
  for (let n = el.parentElement; n && n !== stop; n = n.parentElement) {
    if (n.dataset && n.dataset.group) out.push(n);
  }
  return out;
}

export function focus(el, opts) {
  if (!el) return;
  opts = opts || {};
  if (el !== current) {
    if (current) {
      current.classList.remove('focused');
      if (document.activeElement === current) current.blur();
    }
    current = el;
    el.classList.add('focused');
    groupsOf(el, document.body).forEach((g) => (g.__last = el));
  }
  if (!opts.noScroll) ensureVisible(el);
  if (el.__focus) el.__focus(el);
  listeners.forEach((fn) => fn(el));
}

export function focusFirst(root) {
  const all = focusables(root);
  if (all.length) {
    focus(all[0]);
    return true;
  }
  return false;
}

export function activate() {
  if (current && current.__activate && current.isConnected) current.__activate(current);
}

export function move(dir) {
  const layer = topLayer();
  if (!layer) return false;
  const all = focusables(layer.el);
  if (!current || !layer.el.contains(current) || !visible(current)) {
    if (all.length) focus(all[0]);
    return true;
  }
  // A column like the side menu keeps Up and Down to itself, so they never
  // slip into content that sits under it while it is expanded.
  const vertical = dir === 'up' || dir === 'down';
  const column = vertical && current.closest('[data-column]');
  // Nor do Up and Down from the content enter the column: on the last row, Down
  // would otherwise land on the profile at the bottom of the menu. Left reaches it.
  const candidates = column
    ? all.filter((el) => column.contains(el))
    : vertical
      ? all.filter((el) => !el.closest('[data-column]'))
      : all;
  const r = current.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  let best = null;
  let bestScore = Infinity;
  for (const el of candidates) {
    if (el === current) continue;
    const c = el.getBoundingClientRect();
    const ex = c.left + c.width / 2;
    const ey = c.top + c.height / 2;
    const hGap = Math.max(0, c.left - r.right, r.left - c.right);
    const vGap = Math.max(0, c.top - r.bottom, r.top - c.bottom);
    let score;
    if (dir === 'left' || dir === 'right') {
      const ok = dir === 'left' ? ex < cx && c.right <= cx : ex > cx && c.left >= cx;
      if (!ok) continue;
      score = hGap + vGap * 4 + Math.abs(ey - cy) * 0.5;
    } else {
      const ok = dir === 'up' ? ey < cy && c.bottom <= cy : ey > cy && c.top >= cy;
      if (!ok) continue;
      score = vGap + hGap * 4 + Math.abs(ex - cx) * 0.5;
    }
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (!best) return false;

  // Entering a group from outside returns to what was focused there last.
  const groups = groupsOf(best, layer.el);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (g.contains(current)) continue;
    const last = g.__last;
    if (last && last !== best && last.isConnected && g.contains(last) && visible(last)) best = last;
    break;
  }
  focus(best);
  return true;
}

// Rows keep the focused card at their left edge, the way TV launchers do.
function ensureVisible(el) {
  const track = el.closest('.track');
  if (track) {
    let item = el;
    while (item.parentElement && item.parentElement !== track) item = item.parentElement;
    const first = track.firstElementChild;
    const viewport = track.parentElement;
    const maxX = Math.max(0, track.scrollWidth - viewport.clientWidth);
    const x = Math.max(0, Math.min(item.offsetLeft - (first ? first.offsetLeft : 0), maxX));
    track.style.transform = 'translate3d(' + -x + 'px,0,0)';
  }
  const scroller = el.closest('.scroller');
  if (scroller) {
    const sr = scroller.getBoundingClientRect();
    const margin = sr.height * 0.12;
    // A row taller than the screen, like a long song list, would be scrolled to
    // its bottom and hide the focused item, so only the item is kept in view.
    const row = el.closest('.row');
    const target = row && row.getBoundingClientRect().height <= sr.height - 2 * margin ? row : el;
    const tr = target.getBoundingClientRect();
    const top = tr.top - sr.top + scroller.scrollTop;
    let y = scroller.scrollTop;
    if (scroller.dataset.scroll === 'row') {
      y = top - margin * 0.25;
    } else if (tr.top < sr.top + margin) {
      y = top - margin;
    } else if (tr.bottom > sr.bottom - margin) {
      y = top + tr.height - sr.height + margin;
    }
    scroller.scrollTop = Math.max(0, Math.min(y, scroller.scrollHeight - scroller.clientHeight));
  }
}
