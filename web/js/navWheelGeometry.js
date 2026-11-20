// Pure geometry + motion helpers for the navigation wheel (navWheel.js).
//
// Coordinate system used throughout:
//   origin = the dial's centre, which sits on the top edge of the viewport (top-centre),
//   x grows to the right, y grows downwards (screen space).
//   An angle θ is measured from the +y axis (straight down = the "selection notch"),
//   positive towards +x. A point on a circle of radius r is (r·sinθ, r·cosθ).
// Only the lower half of the circle (|θ| ≤ 90°) is on screen, so the dial reads as a
// half-wheel hanging from the top edge, and θ = 0 is the point closest to the content.

export const DIAL_RADIUS_DESKTOP = 280;   // ~560px wide half-dial on desktop
export const MOBILE_BREAKPOINT = 720;     // below this the dial spans the full viewport width
export const MAX_RADIUS_VH = 0.62;        // never cover more than 62% of the viewport height
export const MIN_RADIUS = 150;
export const ITEM_RADIUS_RATIO = 0.6;     // items ride a circle at 60% of the dial radius
export const MIN_ITEM_CHORD = 92;         // px between neighbouring item centres (room for labels)
export const MAX_STEP_DEG = 46;           // widest spacing, used when there are few items
export const VISIBLE_DEG = 96;            // beyond this an item has slipped above the top edge
export const FADE_START_DEG = 56;         // items start fading out past this angle
export const TICKS_PER_STEP = 4;          // rim tick marks between two items (rotary-knob feel)
export const MOMENTUM_S = 0.22;           // how far (in seconds of velocity) a flick carries
export const SETTLE_POS = 0.002;          // spring is "at rest" below this offset (item units)
export const SETTLE_VEL = 0.02;           // ...and below this speed (items / second)
const VELOCITY_WINDOW_MS = 90;            // only the last ~90ms of a drag decides the flick speed
const MAX_SPRING_DT = 1 / 120;            // integrate the spring in small sub-steps for stability

const DEG = Math.PI / 180;

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const mod = (a, n) => ((a % n) + n) % n;

/** Signed shortest offset of `a` on a ring of length n, in the range (-n/2, n/2]. */
export function wrapSigned(a, n) {
  const m = mod(a, n);
  return m > n / 2 ? m - n : m;
}

/** Dial dimensions for the current viewport and item count. */
export function computeGeometry(viewportW, viewportH, count) {
  const isCompact = viewportW < MOBILE_BREAKPOINT;
  const byWidth = isCompact ? viewportW / 2 : DIAL_RADIUS_DESKTOP;
  const radius = Math.round(Math.max(MIN_RADIUS, Math.min(byWidth, viewportH * MAX_RADIUS_VH)));
  const itemRadius = Math.round(radius * ITEM_RADIUS_RATIO);
  // Smallest angle that still keeps MIN_ITEM_CHORD between neighbours on the item circle:
  // chord = 2·r·sin(step/2)  ⇒  step = 2·asin(chord / 2r).
  const minStep = 2 * Math.asin(Math.min(1, MIN_ITEM_CHORD / (2 * itemRadius))) / DEG;
  const evenStep = 360 / count; // what a full rotary dial would use
  const stepDeg = clamp(evenStep, minStep, Math.max(minStep, MAX_STEP_DEG));
  // Arc length between two items: dragging the pointer this far moves exactly one item.
  const pxPerItem = itemRadius * stepDeg * DEG;
  return { isCompact, radius, itemRadius, stepDeg, pxPerItem, count };
}

/**
 * Where item i draws when the dial is at continuous position `pos` (in item units).
 * The list is cyclic: d is the item's signed distance from the notch, wrapped to the ring.
 */
export function itemPose(index, pos, geo) {
  const { count, stepDeg, itemRadius } = geo;
  const d = wrapSigned(index - pos, count);
  const dist = Math.abs(d);
  const theta = d * stepDeg;
  const absTheta = Math.abs(theta);
  // Fade out towards the top edge, and also near the wrap seam (|d| → n/2) so an item
  // jumping from one end of the ring to the other is never visible.
  const edgeAlpha = clamp((VISIBLE_DEG - absTheta) / (VISIBLE_DEG - FADE_START_DEG), 0, 1);
  const seamAlpha = clamp((count / 2 - dist) * 2, 0, 1);
  const alpha = Math.min(edgeAlpha, count > 2 ? seamAlpha : 1);
  const closeness = clamp(1 - dist, 0, 1); // 1 exactly in the notch
  return {
    d,
    x: itemRadius * Math.sin(theta * DEG),
    y: itemRadius * Math.cos(theta * DEG),
    scale: 1 - 0.08 * Math.min(dist, 3) + 0.22 * closeness,
    alpha,
    closeness,
    labelAlpha: clamp(1 - dist * 0.45, 0, 1) * alpha,
  };
}

/** Rotation (deg, CSS clockwise) that keeps the major rim ticks aligned with the items. */
export function tickRotation(pos, geo) {
  // Majors are drawn at θ = k·step. Items sit at θ = (i − pos)·step, so the tick ring must
  // shift by −frac(pos)·step. CSS rotate(α) maps θ → θ − α, hence α = frac(pos)·step.
  return mod(pos, 1) * geo.stepDeg;
}

/** SVG markup for the rim ticks, covering the visible lower half plus one step of slack. */
export function ticksSvg(geo) {
  const { radius, stepDeg } = geo;
  const span = VISIBLE_DEG + stepDeg;
  const inc = stepDeg / TICKS_PER_STEP;
  const lines = [];
  for (let k = -Math.ceil(span / inc); k <= Math.ceil(span / inc); k += 1) {
    const isMajor = k % TICKS_PER_STEP === 0;
    const t = k * inc * DEG;
    const r1 = radius - 6;
    const r0 = r1 - (isMajor ? 14 : 7);
    const [s, c] = [Math.sin(t), Math.cos(t)];
    lines.push(`<line class="${isMajor ? 'nw-tick nw-tick--major' : 'nw-tick'}" x1="${(r0 * s).toFixed(1)}" y1="${(r0 * c).toFixed(1)}" x2="${(r1 * s).toFixed(1)}" y2="${(r1 * c).toFixed(1)}"/>`);
  }
  const size = radius * 2;
  return `<svg viewBox="${-radius} ${-radius} ${size} ${size}" width="${size}" height="${size}" aria-hidden="true" focusable="false">${lines.join('')}</svg>`;
}

/** Index of the item matching `path`: exact match first, otherwise the longest prefix. */
export function matchCurrent(items, path) {
  const clean = String(path || '/').split(/[?#]/)[0] || '/';
  const exact = items.findIndex((it) => it.to === clean);
  if (exact !== -1) return exact;
  let best = -1;
  items.forEach((it, i) => {
    const prefix = it.to.endsWith('/') ? it.to : it.to + '/';
    const isPrefix = it.to === '/' || clean.startsWith(prefix);
    if (isPrefix && (best === -1 || it.to.length > items[best].to.length)) best = i;
  });
  return best;
}

/** Nearest continuous position at which item `index` sits in the notch. */
export function nearestPosFor(index, pos, count) {
  return Math.round(pos + wrapSigned(index - pos, count));
}

/** Distance from a point to an axis-aligned rect (0 when inside). */
export function distanceToRect(x, y, r) {
  const dx = Math.max(r.left - x, 0, x - r.right);
  const dy = Math.max(r.top - y, 0, y - r.bottom);
  return Math.hypot(dx, dy);
}

/** Distance from the dial centre, or Infinity when the point is above the top edge. */
export function radialDistance(x, y, centreX) {
  return y < 0 ? Infinity : Math.hypot(x - centreX, y);
}

/** Damped spring integration towards `target`. Returns a new { pos, vel }. */
export function springStep({ pos, vel }, target, dt, { stiffness, damping }) {
  let p = pos;
  let v = vel;
  const steps = Math.max(1, Math.ceil(dt / MAX_SPRING_DT));
  const h = dt / steps;
  for (let i = 0; i < steps; i += 1) {
    v += (stiffness * (target - p) - damping * v) * h; // semi-implicit Euler
    p += v * h;
  }
  return { pos: p, vel: v };
}

export const isSettled = ({ pos, vel }, target) =>
  Math.abs(target - pos) < SETTLE_POS && Math.abs(vel) < SETTLE_VEL;

/** Keep only recent drag samples; returns a new array. */
export function pushSample(samples, t, pos) {
  return [...samples.filter((s) => t - s.t <= VELOCITY_WINDOW_MS), { t, pos }];
}

/** Velocity (items / second) across the recent drag samples. */
export function sampleVelocity(samples) {
  if (samples.length < 2) return 0;
  const a = samples[0];
  const b = samples[samples.length - 1];
  const dt = (b.t - a.t) / 1000;
  return dt > 0 ? (b.pos - a.pos) / dt : 0;
}

/** Where a flick should come to rest: momentum carry, snapped to an item, capped to one lap. */
export function flickTarget(pos, vel, count) {
  const carry = clamp(vel * MOMENTUM_S, -count, count);
  return Math.round(pos + carry);
}

// ---------- non-geometric pure helpers shared with navWheel.js ----------

/** Unread counts: non-negative integers only (anything else becomes 0). */
export const sanitizeCount = (c) => (Number.isFinite(Number(c)) && Number(c) > 0 ? Math.floor(Number(c)) : 0);

export function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new TypeError('createNavWheel: items must be a non-empty array');
  }
  // Copy + freeze: the caller's array and objects are never touched.
  return Object.freeze(items.map((it, i) => {
    if (!it || typeof it.to !== 'string' || typeof it.label !== 'string') {
      throw new TypeError(`createNavWheel: item ${i} needs string "to" and "label"`);
    }
    return Object.freeze({ to: it.to, label: it.label, ic: it.ic || 'home', badge: sanitizeCount(it.badge) });
  }));
}

/** Badge text, capped (e.g. 12 → "9+"). */
export const badgeText = (count, cap) => (count > cap ? `${cap}+` : String(count));

/** Dock hint dot k (0..2·perSide−1) → neighbour offset −perSide..−1, +1..+perSide. */
export const dockNeighbourOffset = (k, perSide) => (k < perSide ? k - perSide : k - perSide + 1);
