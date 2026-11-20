// Cached copy of GET /api/settings for the signed-in user (values, locks, disabled pages, schema).
import { api } from './api.js';

const EMPTY = Object.freeze({ values: {}, locks: {}, disabled: [], schema: [], loaded: false });
let state = EMPTY;
const subs = new Set();

function set(next) {
  state = Object.freeze({
    values: next?.values || {},
    locks: next?.locks || {},
    disabled: next?.disabled || [],
    schema: next?.schema || [],
    loaded: Boolean(next),
  });
  subs.forEach((fn) => fn(state));
}

export const getSettings = () => state;
export function onSettings(fn) { subs.add(fn); return () => subs.delete(fn); }
export const isDisabled = (key) => Boolean(key) && state.disabled.includes(key);
export const setting = (key, fallback) => (key in state.values ? state.values[key] : fallback);

/** Loads settings; never throws (an older server without /settings just yields defaults). */
export async function loadSettings() {
  try { set(await api.get('/settings')); }
  catch (e) { console.warn('[settings] could not load:', e.message); set({ values: {}, locks: {}, disabled: [], schema: [] }); }
  return state;
}
/** PATCH one or more keys; throws so callers can show the error (e.g. a locked key → 403). */
export async function patchSettings(patch) {
  set(await api.patch('/settings', patch));
  return state;
}
export function resetSettings() { state = EMPTY; subs.forEach((fn) => fn(state)); }
