// Saphron Sua — navigation wheel.
// A frosted-glass half-dial that hangs from the top-centre of the viewport. At rest it is a
// small "dock" showing the current page; near the pointer (or on click / tap / keyboard focus)
// it opens into a rotary dial of pages that can be dragged, flicked, scrolled or stepped with
// the arrow keys. Geometry + physics live in navWheelGeometry.js; this file owns DOM + input.
import { el, icon } from './ui.js';
import {
  computeGeometry, itemPose, tickRotation, ticksSvg, matchCurrent, nearestPosFor, mod,
  distanceToRect, radialDistance, springStep, isSettled, pushSample, sampleVelocity, flickTarget,
  validateItems, sanitizeCount, badgeText, dockNeighbourOffset,
} from './navWheelGeometry.js';

const DOCK_W = 220;                 // resting semicircle width (px)
const DOCK_H = 64;                  // resting semicircle height (px)
const PROXIMITY_PX = 90;            // pointer this close to the dock opens the wheel
const LEAVE_MARGIN_PX = 28;         // slack around the open dial before it counts as "left"
const CLOSE_DELAY_MS = 400;         // collapse delay after the pointer leaves
const DRAG_THRESHOLD_PX = 6;        // movement before a press becomes a drag (not a click)
const RIM_BAND_RATIO = 0.8;         // hovering beyond 80% of the radius scrubs the rim like a knob
const WHEEL_STEP_PX = 40;           // accumulated scroll distance for one detent
const WHEEL_LINE_PX = 16;           // deltaMode=1 (lines) → px
const WHEEL_IDLE_MS = 180;          // forget partial scroll after this pause
const HAPTIC_MS = 8;
const MAX_DT_S = 1 / 30;            // clamp frame time after tab switches / jank
const MIN_HIT_ALPHA = 0.15;         // nearly invisible items stop taking clicks
const BADGE_CAP = 9;
const DOCK_NEIGHBOURS = 2;          // hint dots on each side of the dock
const SPRING = { stiffness: 170, damping: 20 }; // damping ratio ≈ 0.77: a small, soft overshoot
let instanceCount = 0;
// Set when a wheel commits a navigation. The shell then re-creates the wheel; the new one starts
// "latched" so the still-nearby pointer does not instantly re-open it.
let carryLatch = false;

/**
 * @param {{ items: Array<{to:string,label:string,ic?:string,badge?:number}>,
 *           current?: string, onNavigate: (to:string) => void }} options
 * @returns {{ el: HTMLElement, setCurrent(path:string):void, setBadge(to:string,count:number):void, destroy():void }}
 */
export function createNavWheel({ items, current = '/', onNavigate } = {}) {
  const list = validateItems(items);
  if (typeof onNavigate !== 'function') throw new TypeError('createNavWheel: onNavigate must be a function');
  const w = {
    list,
    n: list.length,
    onNavigate,
    ac: new AbortController(),
    reduce: window.matchMedia('(prefers-reduced-motion: reduce)'),
    hover: window.matchMedia('(hover: hover)'),
    s: initialState(list, current),
    dom: null,
  };
  carryLatch = false;
  w.dom = buildDom(w);
  applyGeometry(w);
  bindEvents(w);
  renderDock(w);
  render(w);
  return {
    el: w.dom.root,
    setCurrent: (path) => setCurrent(w, path),
    setBadge: (to, count) => setBadge(w, to, count),
    destroy: () => destroy(w),
  };
}

// ---------- setup ----------

function initialState(list, current) {
  const currentIdx = matchCurrent(list, current);
  const home = Math.max(0, currentIdx);
  return {
    isOpen: false, openedBy: null, isDestroyed: false, isLatched: carryLatch, suppressFocusOpen: false,
    currentIdx, currentPath: String(current), armed: home,
    pos: home, vel: 0, target: home, mode: 'idle', // mode: idle | spring | drag
    badges: new Map(list.map((it) => [it.to, it.badge])),
    geo: null, raf: 0, lastT: 0, isDirty: true, needsGeometry: false, pendingPointer: null,
    closeTimer: 0, wheelTimer: 0, wheelAcc: 0, hasGesture: false,
    drag: null, suppressClick: false, scrubRaw: null, hoverX: null,
  };
}

function buildDom(w) {
  const id = `nw-dial-${(instanceCount += 1)}`;
  const dockIco = el('span', { class: 'nw-dock__ico', 'aria-hidden': 'true' });
  const dockBadge = el('span', { class: 'nw-badge nw-dock__badge', 'aria-hidden': 'true', hidden: true });
  const dockLbl = el('b', { class: 'nw-dock__lbl' });
  const side = () => Array.from({ length: DOCK_NEIGHBOURS }, () => el('i'));
  const [left, right] = [side(), side()];
  const dots = el('span', { class: 'nw-dock__dots', 'aria-hidden': 'true' }, [...left, el('i', { class: 'is-current' }), ...right]);
  const dock = el('button', {
    type: 'button', class: 'nw-dock', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': id,
  }, [
    el('span', { class: 'nw-sheen', 'aria-hidden': 'true' }),
    el('span', { class: 'nw-dock__icowrap' }, [dockIco, dockBadge]),
    el('span', { class: 'nw-dock__txt' }, [el('small', { class: 'nw-dock__cap', text: 'You are on' }), dockLbl]),
    dots,
  ]);
  const items = w.list.map(buildItem);
  const ticks = el('div', { class: 'nw-ticks', 'aria-hidden': 'true' });
  const slot = el('div', { class: 'nw-slot', 'aria-hidden': 'true' });
  const dial = el('div', { class: 'nw-dial', id, role: 'menu', 'aria-label': 'Pages', 'aria-orientation': 'horizontal' }, [
    el('div', { class: 'nw-sheen', 'aria-hidden': 'true' }), ticks, el('div', { class: 'nw-notch', 'aria-hidden': 'true' }), slot,
    ...items.map((it) => it.btn),
  ]);
  dial.inert = true;
  // Dock first in DOM so Tab goes dock → items; CSS z-index keeps the dock on top.
  const root = el('div', { class: 'nw' }, [dock, dial]);
  return { root, dock, dockIco, dockLbl, dockBadge, dots: [...left, ...right], dial, ticks, slot, items };
}

function buildItem(it, i) {
  const fill = el('span', { class: 'nw-item__fill', 'aria-hidden': 'true' });
  const badge = el('span', { class: 'nw-badge nw-item__badge', 'aria-hidden': 'true', hidden: true });
  const disc = el('span', { class: 'nw-item__disc', html: icon(it.ic, 22) });
  disc.prepend(fill);
  disc.append(badge);
  const label = el('span', { class: 'nw-item__lbl', text: it.label });
  const btn = el('button', { type: 'button', class: 'nw-item', role: 'menuitem', dataset: { index: String(i) } }, [disc, label]);
  return { btn, fill, badge, label };
}

function applyGeometry(w) {
  const { s, dom } = w;
  s.geo = computeGeometry(document.documentElement.clientWidth, window.innerHeight, w.n);
  const { radius, itemRadius, isCompact } = s.geo;
  const vars = { '--nw-r': `${radius}px`, '--nw-ir': `${itemRadius}px`, '--nw-dock-w': `${DOCK_W}px`,
    '--nw-dock-h': `${DOCK_H}px`, '--nw-closed-scale': (DOCK_W / (2 * radius)).toFixed(3) };
  Object.entries(vars).forEach(([k, v]) => dom.root.style.setProperty(k, v));
  dom.root.classList.toggle('is-compact', isCompact);
  dom.ticks.innerHTML = ticksSvg(s.geo);
  s.isDirty = true;
}

function bindEvents(w) {
  const { dom } = w;
  const opt = { signal: w.ac.signal };
  const on = (target, type, fn, extra = {}) => target.addEventListener(type, (e) => fn(w, e), { ...opt, ...extra });
  on(window, 'pointermove', queuePointer, { passive: true });
  on(window, 'resize', () => { w.s.needsGeometry = true; requestTick(w); });
  on(document, 'pointerdown', onOutsidePointer, { capture: true });
  on(document, 'keydown', onKey);
  on(dom.dock, 'click', onDockClick);
  on(dom.dock, 'focus', onDockFocus);
  on(dom.dial, 'pointerdown', onDialDown);
  on(dom.dial, 'pointermove', onDialMove);
  on(dom.dial, 'pointerup', onDialUp);
  on(dom.dial, 'pointercancel', onDialUp);
  on(dom.dial, 'pointerleave', () => { w.s.scrubRaw = null; w.s.hoverX = null; dom.dial.classList.remove('is-scrubbing'); });
  on(dom.dial, 'wheel', onWheel, { passive: false });
  on(dom.dial, 'click', onItemClick);
  on(dom.dial, 'focusin', onItemFocus);
  on(dom.root, 'focusout', onFocusOut);
}

// ---------- frame loop (one rAF; stops itself when nothing moves) ----------

function requestTick(w) {
  if (!w.s.raf && !w.s.isDestroyed) w.s.raf = window.requestAnimationFrame((t) => frame(w, t));
}

function frame(w, t) {
  const { s } = w;
  s.raf = 0;
  const dt = s.lastT ? Math.min((t - s.lastT) / 1000, MAX_DT_S) : 1 / 60;
  if (s.needsGeometry) { s.needsGeometry = false; applyGeometry(w); }
  if (s.pendingPointer) { const p = s.pendingPointer; s.pendingPointer = null; handleProximity(w, p); }
  const isMoving = stepMotion(w, dt);
  if (s.isDirty || isMoving) render(w);
  s.isDirty = false;
  s.lastT = isMoving ? t : 0;
  if (isMoving) requestTick(w);
}

function stepMotion(w, dt) {
  const { s } = w;
  if (s.mode !== 'spring') return false;
  const next = springStep(s, s.target, dt, SPRING);
  if (isSettled(next, s.target)) {
    Object.assign(s, { pos: s.target, vel: 0, mode: 'idle', isDirty: true });
    return false;
  }
  Object.assign(s, next);
  return true;
}

function render(w) {
  const { s, dom } = w;
  dom.items.forEach((item, i) => renderItem(item, itemPose(i, s.pos, s.geo)));
  dom.ticks.style.transform = `translate(-50%, -50%) rotate(${tickRotation(s.pos, s.geo).toFixed(2)}deg)`;
  const armed = mod(Math.round(s.pos), w.n);
  if (armed !== s.armed) onDetent(w, armed);
}

function renderItem({ btn, fill, label }, p) {
  btn.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${p.scale.toFixed(3)})`;
  btn.style.opacity = p.alpha.toFixed(3);
  btn.style.pointerEvents = p.alpha < MIN_HIT_ALPHA ? 'none' : '';
  fill.style.opacity = p.closeness.toFixed(3);
  label.style.opacity = p.labelAlpha.toFixed(3);
}

function setArmed(w, idx) {
  w.dom.items[w.s.armed]?.btn.classList.remove('is-armed');
  w.dom.items[idx].btn.classList.add('is-armed');
  w.s.armed = idx;
}

/** An item just passed into the notch: tick visually and (where supported) physically. */
function onDetent(w, idx) {
  setArmed(w, idx);
  if (!w.s.isOpen) return;
  if (!w.reduce.matches) {
    w.dom.slot.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }],
      { duration: 180, easing: 'cubic-bezier(.2,.8,.3,1)' });
  }
  const activation = navigator.userActivation;
  const isAllowed = w.s.hasGesture && (!activation || activation.hasBeenActive);
  if (isAllowed && typeof navigator.vibrate === 'function') navigator.vibrate(HAPTIC_MS);
}

function setTarget(w, target) {
  const { s } = w;
  s.target = target;
  if (w.reduce.matches) Object.assign(s, { pos: target, vel: 0, mode: 'idle' });
  else s.mode = 'spring';
  s.isDirty = true;
  requestTick(w);
}

const baseTarget = (s) => (s.mode === 'spring' ? s.target : Math.round(s.pos));
const stepBy = (w, delta) => setTarget(w, baseTarget(w.s) + delta);
const goTo = (w, idx) => setTarget(w, nearestPosFor(idx, baseTarget(w.s), w.n));

// ---------- open / close / commit ----------

function openWheel(w, by) {
  const { s, dom } = w;
  if (s.isOpen || s.isDestroyed) return;
  cancelClose(w);
  const home = Math.max(0, s.currentIdx);
  Object.assign(s, { isOpen: true, openedBy: by, vel: 0, mode: 'idle', isDirty: true });
  s.pos = nearestPosFor(home, s.pos, w.n);
  s.target = s.pos;
  setArmed(w, home);
  dom.dial.inert = false;
  dom.root.classList.add('is-open');
  dom.dock.setAttribute('aria-expanded', 'true');
  requestTick(w);
}

function closeWheel(w, { focusDock = false, latch = false } = {}) {
  const { s, dom } = w;
  if (!s.isOpen) return;
  cancelClose(w);
  Object.assign(s, { isOpen: false, openedBy: null, drag: null, scrubRaw: null, isLatched: latch });
  if (focusDock || dom.dial.contains(document.activeElement)) {
    s.suppressFocusOpen = true; // focusing the dock must not immediately re-open the wheel
    dom.dock.focus({ preventScroll: true });
    s.suppressFocusOpen = false;
  }
  dom.dial.inert = true;
  dom.root.classList.remove('is-open', 'is-dragging');
  dom.dial.classList.remove('is-scrubbing');
  dom.dock.setAttribute('aria-expanded', 'false');
}

function scheduleClose(w) {
  if (w.s.closeTimer) return;
  w.s.closeTimer = window.setTimeout(() => { w.s.closeTimer = 0; closeWheel(w); }, CLOSE_DELAY_MS);
}

function cancelClose(w) {
  window.clearTimeout(w.s.closeTimer);
  w.s.closeTimer = 0;
}

function commit(w, idx, { viaKeyboard = false } = {}) {
  const { s, list } = w;
  if (!s.isOpen || s.isDestroyed || !list[idx]) return;
  const { to } = list[idx];
  const isSamePage = idx === s.currentIdx && to === s.currentPath;
  goTo(w, idx);
  closeWheel(w, { focusDock: viaKeyboard, latch: true });
  if (isSamePage) return;
  applyCurrent(w, idx, to);
  carryLatch = true;
  try {
    w.onNavigate(to); // may synchronously destroy this wheel (shell re-render) — nothing runs after
  } catch (err) {
    console.error('[navWheel] onNavigate threw', err);
  }
}

// ---------- current page + badges ----------

function setCurrent(w, path) {
  if (w.s.isDestroyed) return;
  applyCurrent(w, matchCurrent(w.list, path), String(path));
  if (!w.s.isOpen && w.s.currentIdx >= 0) goTo(w, w.s.currentIdx);
}

function applyCurrent(w, idx, path) {
  Object.assign(w.s, { currentIdx: idx, currentPath: path });
  renderDock(w);
}

function setBadge(w, to, count) {
  const { s } = w;
  if (s.isDestroyed) return;
  if (!s.badges.has(to)) { console.warn(`[navWheel] setBadge: no item for "${to}"`); return; }
  s.badges = new Map(s.badges).set(to, sanitizeCount(count));
  renderDock(w);
}

function setBadgeEl(node, count) {
  node.hidden = count <= 0;
  node.textContent = badgeText(count, BADGE_CAP);
}

function renderDock(w) {
  const { s, dom, list, n } = w;
  const cur = list[s.currentIdx] || null;
  const badgeOf = (i) => s.badges.get(list[i].to) || 0;
  dom.dockIco.innerHTML = icon(cur ? cur.ic : 'menu', 20);
  dom.dockLbl.textContent = cur ? cur.label : 'Menu';
  dom.dots.forEach((dot, k) => {
    const offset = dockNeighbourOffset(k, DOCK_NEIGHBOURS);
    dot.hidden = n < Math.abs(offset) * 2 + 1; // too few pages for distinct neighbours
    dot.classList.toggle('has-badge', badgeOf(mod(Math.max(0, s.currentIdx) + offset, n)) > 0);
  });
  const total = list.reduce((sum, _it, i) => sum + badgeOf(i), 0);
  setBadgeEl(dom.dockBadge, total);
  const unread = total ? `, ${total} unread` : '';
  dom.dock.setAttribute('aria-label', `Navigation, current page: ${cur ? cur.label : 'none'}${unread}. Open page wheel`);
  dom.items.forEach(({ btn, badge }, i) => {
    const count = badgeOf(i);
    setBadgeEl(badge, count);
    btn.setAttribute('aria-label', `${list[i].label}${count ? `, ${count} new` : ''}`);
    if (i === s.currentIdx) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
}

// ---------- pointer: proximity, drag, rim scrub ----------

function queuePointer(w, e) {
  w.s.pendingPointer = { x: e.clientX, y: e.clientY, type: e.pointerType };
  requestTick(w); // processed once per frame (rAF-throttled)
}

function handleProximity(w, p) {
  const { s } = w;
  if (p.type === 'touch' || !w.hover.matches || s.drag) return;
  const cx = document.documentElement.clientWidth / 2;
  const dockRect = { left: cx - DOCK_W / 2, right: cx + DOCK_W / 2, top: 0, bottom: DOCK_H };
  const isNear = distanceToRect(p.x, p.y, dockRect) <= PROXIMITY_PX;
  const isInside = radialDistance(p.x, p.y, cx) <= s.geo.radius + LEAVE_MARGIN_PX;
  if (s.isLatched) {
    // After an explicit close, wait until the pointer has moved away before re-arming.
    if (!isNear && !isInside) s.isLatched = false;
    return;
  }
  if (!s.isOpen) { if (isNear) openWheel(w, 'proximity'); return; }
  if (isNear || isInside) cancelClose(w);
  else if (s.openedBy !== 'keyboard' && s.openedBy !== 'touch') scheduleClose(w);
}

function onDialDown(w, e) {
  const { s } = w;
  if (e.button !== 0 || !s.isOpen) return;
  Object.assign(s, { hasGesture: true, suppressClick: false, scrubRaw: null });
  s.drag = { id: e.pointerId, startX: e.clientX, lastX: e.clientX, isMoving: false, samples: [] };
}

function onDialMove(w, e) {
  const { s } = w;
  if (s.drag && e.pointerId === s.drag.id) dragMove(w, e);
  else if (e.pointerType === 'mouse' && e.buttons === 0 && s.isOpen) scrubMove(w, e);
}

function dragMove(w, e) {
  const { s, dom } = w;
  const d = s.drag;
  if (!d.isMoving) {
    if (Math.abs(e.clientX - d.startX) < DRAG_THRESHOLD_PX) return;
    d.isMoving = true;
    Object.assign(s, { mode: 'drag', vel: 0 });
    capturePointer(dom.dial, e.pointerId);
    dom.root.classList.add('is-dragging');
  }
  // Horizontal travel maps to arc length on the item circle, so items track the pointer.
  s.pos -= (e.clientX - d.lastX) / s.geo.pxPerItem;
  d.lastX = e.clientX;
  d.samples = pushSample(d.samples, e.timeStamp, s.pos);
  s.isDirty = true;
  requestTick(w);
}

/** Capture keeps the drag alive outside the dial; it throws if the pointer is already gone. */
function capturePointer(node, id) {
  try {
    node.setPointerCapture(id);
  } catch (err) {
    // Pointer released between events (or synthetic): the drag still works inside the dial.
    if (err?.name !== 'NotFoundError') throw err;
  }
}

function onDialUp(w, e) {
  const { s, dom } = w;
  const d = s.drag;
  if (!d || e.pointerId !== d.id) return;
  s.drag = null;
  dom.root.classList.remove('is-dragging');
  if (!d.isMoving) return;
  s.suppressClick = true; // the click that follows a drag must not navigate
  const vel = e.type === 'pointercancel' ? 0 : sampleVelocity(pushSample(d.samples, e.timeStamp, s.pos));
  s.vel = vel;
  setTarget(w, w.reduce.matches ? Math.round(s.pos) : flickTarget(s.pos, vel, w.n));
}

/** Mouse hovering on the outer rim (the tick band) turns the dial one detent at a time. */
function scrubMove(w, e) {
  const { s, dom } = w;
  const cx = document.documentElement.clientWidth / 2;
  const isInRim = radialDistance(e.clientX, e.clientY, cx) >= s.geo.radius * RIM_BAND_RATIO;
  dom.dial.classList.toggle('is-scrubbing', isInRim);
  if (!isInRim || s.hoverX === null) {
    Object.assign(s, { hoverX: isInRim ? e.clientX : null, scrubRaw: null });
    return;
  }
  if (s.scrubRaw === null) s.scrubRaw = baseTarget(s);
  s.scrubRaw -= (e.clientX - s.hoverX) / s.geo.pxPerItem;
  s.hoverX = e.clientX;
  const next = Math.round(s.scrubRaw);
  if (next !== s.target) setTarget(w, next);
}

function onWheel(w, e) {
  const { s } = w;
  if (!s.isOpen) return;
  e.preventDefault();
  s.hasGesture = true;
  const unit = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? window.innerHeight : 1;
  const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
  window.clearTimeout(s.wheelTimer);
  s.wheelTimer = window.setTimeout(() => { s.wheelAcc = 0; }, WHEEL_IDLE_MS);
  s.wheelAcc += delta;
  if (Math.abs(s.wheelAcc) < WHEEL_STEP_PX) return;
  stepBy(w, Math.sign(s.wheelAcc)); // one item per detent, however large the delta
  s.wheelAcc = 0;
}

function onOutsidePointer(w, e) {
  if (w.s.isOpen && !w.dom.root.contains(e.target)) closeWheel(w);
}

// ---------- dock, items, keyboard ----------

function onDockClick(w, e) {
  const { s } = w;
  s.hasGesture = true;
  const by = e.pointerType || (e.detail === 0 ? 'keyboard' : 'mouse');
  if (!s.isOpen) { openWheel(w, by === 'touch' || by === 'keyboard' ? by : 'click'); return; }
  // Opened by proximity, then clicked: the user wants it — pin it instead of toggling shut.
  if (s.openedBy === 'proximity') { s.openedBy = 'click'; return; }
  closeWheel(w, { latch: by !== 'touch' });
}

function onDockFocus(w) {
  if (!w.s.suppressFocusOpen && w.dom.dock.matches(':focus-visible')) openWheel(w, 'keyboard');
}

function itemIndexFrom(w, target) {
  const btn = target?.closest?.('.nw-item');
  return btn && w.dom.dial.contains(btn) ? Number(btn.dataset.index) : -1;
}

function onItemClick(w, e) {
  const idx = itemIndexFrom(w, e.target);
  if (idx < 0) return;
  if (w.s.suppressClick) { w.s.suppressClick = false; return; }
  commit(w, idx, { viaKeyboard: e.detail === 0 });
}

function onItemFocus(w, e) {
  const idx = itemIndexFrom(w, e.target);
  // Only keyboard focus rotates (a mouse press focuses too, but it may be starting a drag).
  if (idx < 0 || !e.target.matches(':focus-visible')) return;
  if (mod(w.s.target, w.n) !== idx) goTo(w, idx);
}

function onFocusOut(w, e) {
  const { s, dom } = w;
  if (!s.isOpen || s.openedBy !== 'keyboard') return;
  if (!e.relatedTarget || !dom.root.contains(e.relatedTarget)) closeWheel(w);
}

/** Roving focus: after a keyboard step, focus follows the item in the notch. */
function focusTarget(w) {
  if (!w.dom.dial.contains(document.activeElement)) return;
  w.dom.items[mod(w.s.target, w.n)].btn.focus({ preventScroll: true });
}

// Always the armed (notch) item: keyboard focus follows the notch, and a mouse-focused item
// that started a drag must not win over what the drag armed.
const commitFromKey = (w) => commit(w, mod(baseTarget(w.s), w.n), { viaKeyboard: true });

const rotateKey = (delta) => (w) => { stepBy(w, delta); focusTarget(w); };
const jumpKey = (pick) => (w) => { goTo(w, pick(w.n)); focusTarget(w); };
const KEY_ACTIONS = {
  ArrowRight: rotateKey(1), ArrowDown: rotateKey(1), ArrowLeft: rotateKey(-1), ArrowUp: rotateKey(-1),
  Home: jumpKey(() => 0), End: jumpKey((n) => n - 1),
  Enter: commitFromKey, ' ': commitFromKey,
  Escape: (w) => closeWheel(w, { focusDock: true, latch: true }),
};

function onKey(w, e) {
  const { s, dom } = w;
  const active = document.activeElement;
  const isInside = dom.root.contains(active);
  const isUnfocused = !active || active === document.body;
  // Only react when focus is in the wheel, or the wheel is open and nothing else has focus
  // (so typing Enter in a search box near the top never navigates).
  if (!isInside && !(s.isOpen && isUnfocused)) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const action = s.isOpen ? KEY_ACTIONS[e.key] : null;
  if (!action) return;
  e.preventDefault();
  s.hasGesture = true;
  action(w, e);
}

// ---------- teardown ----------

function destroy(w) {
  const { s, dom } = w;
  if (s.isDestroyed) return; // idempotent
  s.isDestroyed = true;
  w.ac.abort(); // removes every window / document / element listener at once
  if (s.raf) window.cancelAnimationFrame(s.raf);
  window.clearTimeout(s.closeTimer);
  window.clearTimeout(s.wheelTimer);
  Object.assign(s, { raf: 0, closeTimer: 0, wheelTimer: 0, drag: null, pendingPointer: null });
  dom.root.remove();
}
