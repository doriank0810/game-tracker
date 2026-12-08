// Progress storage: ticks, counters, pins, walkthrough steps, notes, status
// override and "last played", per game. Kept separate from content: saved
// under one localStorage key as versioned JSON, keyed by game id + item id
// (+ guide id + step id). Every storage access is wrapped in try/catch; if
// storage is blocked the app still works in memory for this visit.
//
// Saved shape (schema 1):
// { "schema": 1, "savedAt": 1731650000000, "games": { "<gameId>": {
//     "checked": { "<itemId>": <time ticked> },
//     "counts":  { "<itemId>": 37 },
//     "pinned":  { "<itemId>": <time pinned> },
//     "steps":   { "<guideId>": { "<stepId>": <time ticked> } },
//     "note": "where I left off", "noteAt": <time>,
//     "lastPlayed": <time>, "status": "paused" | null,
//     "starred": { "<sectionId>/<groupId>": <time starred> },   (optional, added later)
//     "lastSection": "<sectionId>" | null, "lastGuide": "<guideId>" | null,
//     "stage": { "n": 23 | null, "pct": 42.5 | null, "typed": "…", "at": <time> } | null,   (open world)
//     "prefs": { "<activityId>": "love" | "no" | "ok" },
//     "skipped": { "<itemId>": <time "not for me"> },
//     "off": { "checked": { "<itemId>": <time unticked> }, "pinned": {…}, "skipped": {…},
//              "starred": {…}, "steps": { "<guideId>": { "<stepId>": <time unticked> } } },
//     "countsAt": { "<itemId>": <time the count last changed> },
//     "prefsAt": { "<activityId>": <time the pick last changed> },
//     "stageAt": <time the stage was last set or cleared>,
//     "base": <time of the last reset or restored backup>,
//     "at": <time this game's progress last changed> } } }
// Everything after "status" is an optional addition: older saves without it
// load fine, so the schema number stays 1.
//
// Sync (js/sync.js) merges two copies of a game entry by entry (mergeGame):
// for every tick, count, step, pin, pick and the stage, the change made last
// wins, on whichever device it was made. Unticking leaves a tombstone in
// "off" so it reaches the other devices instead of being ticked back by an
// older copy. A reset or a restored backup sets "base": the other copy's
// entries from before it are dropped.
import { normStatus } from './content.js';

export const STORAGE_KEY = 'gameTracker.progress';
const META_KEY = 'gameTracker.meta';
export const SCHEMA = 1;
export const APP_ID = 'game-tracker';

const EMPTY_GAME = Object.freeze({
  checked: Object.freeze({}),
  counts: Object.freeze({}),
  pinned: Object.freeze({}),
  steps: Object.freeze({}),
  note: '',
  noteAt: null,
  lastPlayed: null,
  status: null,
  starred: Object.freeze({}),
  lastSection: null,
  lastGuide: null,
  stage: null,
  prefs: Object.freeze({}),
  skipped: Object.freeze({}),
  off: Object.freeze({ checked: Object.freeze({}), pinned: Object.freeze({}), skipped: Object.freeze({}), starred: Object.freeze({}), steps: Object.freeze({}) }),
  countsAt: Object.freeze({}),
  prefsAt: Object.freeze({}),
  stageAt: null,
  base: null,
  at: null,
});

/** Maps of "<key>": <time set>, merged entry by entry; a removal leaves off[field][key] = <time removed>. */
const TIMED = ['checked', 'pinned', 'skipped', 'starred'];

const emptyOff = () => ({ checked: {}, pinned: {}, skipped: {}, starred: {}, steps: {} });

let state = emptyState();
let available = true;
let problem = null;
const listeners = new Set();

function emptyState() {
  return { schema: SCHEMA, games: {} };
}

function emptyGame() {
  return {
    checked: {},
    counts: {},
    pinned: {},
    steps: {},
    note: '',
    noteAt: null,
    lastPlayed: null,
    status: null,
    starred: {},
    lastSection: null,
    lastGuide: null,
    stage: null,
    prefs: {},
    skipped: {},
    off: emptyOff(),
    countsAt: {},
    prefsAt: {},
    stageAt: null,
    base: null,
    at: null,
  };
}

const shortId = (v) => (typeof v === 'string' && v.trim() ? v.slice(0, 300) : null);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const time = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const stamp = (v) => time(v) || 1;

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function readKey(key) {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    available = false;
    return null;
  }
}

function writeKey(key, value) {
  try {
    const s = storage();
    if (!s) return false;
    s.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function cleanGame(raw) {
  const g = emptyGame();
  if (!isObj(raw)) return g;
  if (isObj(raw.checked)) for (const [k, v] of Object.entries(raw.checked)) if (v) g.checked[k] = stamp(v);
  if (isObj(raw.counts)) {
    for (const [k, v] of Object.entries(raw.counts)) {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n > 0) g.counts[k] = n;
    }
  }
  if (isObj(raw.pinned)) for (const [k, v] of Object.entries(raw.pinned)) if (v) g.pinned[k] = stamp(v);
  if (isObj(raw.steps)) {
    for (const [guideId, steps] of Object.entries(raw.steps)) {
      if (!isObj(steps)) continue;
      const m = {};
      for (const [k, v] of Object.entries(steps)) if (v) m[k] = stamp(v);
      if (Object.keys(m).length) g.steps[guideId] = m;
    }
  }
  if (typeof raw.note === 'string') g.note = raw.note.slice(0, 20000);
  g.noteAt = time(raw.noteAt);
  g.lastPlayed = time(raw.lastPlayed);
  g.status = normStatus(raw.status);
  if (isObj(raw.starred)) for (const [k, v] of Object.entries(raw.starred)) if (v) g.starred[k] = stamp(v);
  g.lastSection = shortId(raw.lastSection);
  g.lastGuide = shortId(raw.lastGuide);
  g.stage = cleanStage(raw.stage);
  if (isObj(raw.prefs)) for (const [k, v] of Object.entries(raw.prefs)) if (v === 'love' || v === 'no' || v === 'ok') g.prefs[k] = v;
  if (isObj(raw.skipped)) for (const [k, v] of Object.entries(raw.skipped)) if (v) g.skipped[k] = stamp(v);
  if (isObj(raw.off)) {
    for (const f of TIMED) if (isObj(raw.off[f])) for (const [k, v] of Object.entries(raw.off[f])) if (time(v)) g.off[f][k] = v;
    if (isObj(raw.off.steps)) {
      for (const [guideId, steps] of Object.entries(raw.off.steps)) {
        if (!isObj(steps)) continue;
        const m = {};
        for (const [k, v] of Object.entries(steps)) if (time(v)) m[k] = v;
        if (Object.keys(m).length) g.off.steps[guideId] = m;
      }
    }
  }
  if (isObj(raw.countsAt)) for (const [k, v] of Object.entries(raw.countsAt)) if (time(v)) g.countsAt[k] = v;
  if (isObj(raw.prefsAt)) for (const [k, v] of Object.entries(raw.prefsAt)) if (time(v)) g.prefsAt[k] = v;
  g.stageAt = time(raw.stageAt);
  g.base = time(raw.base);
  g.at = time(raw.at);
  return g;
}

/** Open world: where he is in the story, or null. Needs n (missions done) or pct. */
function cleanStage(raw) {
  if (!isObj(raw)) return null;
  const n = Number.isInteger(raw.n) && raw.n >= 0 ? raw.n : null;
  const pct = typeof raw.pct === 'number' && Number.isFinite(raw.pct) ? Math.max(0, Math.min(100, raw.pct)) : null;
  if (n == null && pct == null) return null;
  return { n, pct, typed: typeof raw.typed === 'string' ? raw.typed.slice(0, 120) : '', at: stamp(raw.at) };
}

function cleanState(raw) {
  const s = emptyState();
  if (!isObj(raw)) return s;
  // Future schema migrations go here (if raw.schema < SCHEMA ...).
  if (isObj(raw.games)) for (const [id, g] of Object.entries(raw.games)) s.games[id] = cleanGame(g);
  return s;
}

function emit(event) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (err) {
      console.error(err);
    }
  }
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function load() {
  problem = null;
  const s = storage();
  if (!s) available = false;
  else {
    try {
      s.setItem('gameTracker.test', '1');
      s.removeItem('gameTracker.test');
      available = true;
    } catch {
      available = false;
    }
  }
  const raw = readKey(STORAGE_KEY);
  if (raw == null) {
    state = emptyState();
    return;
  }
  try {
    state = cleanState(JSON.parse(raw));
  } catch {
    // Keep the unreadable copy so nothing is lost, then start fresh.
    writeKey(`${STORAGE_KEY}.unreadable.${Date.now()}`, raw);
    state = emptyState();
    problem = 'Saved progress on this device could not be read, so the app started fresh. A copy of the old data was kept in browser storage.';
  }
}

function save() {
  state.savedAt = Date.now();
  const ok = writeKey(STORAGE_KEY, JSON.stringify(state));
  if (!ok) emit({ type: 'save-failed' });
  return ok;
}

function commit(gameId) {
  if (state.games[gameId]) state.games[gameId].at = Date.now();
  save();
  emit({ type: 'change', gameId });
}

export const isAvailable = () => available;
export const loadProblem = () => problem;

/** Read-only progress for one game (an empty frozen object if nothing saved). */
export function game(gameId) {
  return state.games[gameId] || EMPTY_GAME;
}

// What the player sees: sync bookkeeping (tombstones, change times, base) is left out.
const visible = ({ off, countsAt, prefsAt, stageAt, base, at, ...rest }) => rest;
const EMPTY_JSON = JSON.stringify(visible(emptyGame()));
/** Nothing saved for this game (a reset game stays as an empty record, so the reset reaches other devices). */
const isBlank = (g) => JSON.stringify(visible(g)) === EMPTY_JSON;

export function savedGameIds() {
  return Object.keys(state.games).filter((id) => !isBlank(state.games[id]));
}

function mut(gameId) {
  if (!state.games[gameId]) state.games[gameId] = emptyGame();
  return state.games[gameId];
}

/** Set or clear one entry of a timed map (checked, pinned, skipped, starred); clearing leaves a tombstone. */
function setTimed(g, field, key, on, now = Date.now()) {
  if (on) {
    g[field][key] = now;
    delete g.off[field][key];
  } else {
    delete g[field][key];
    g.off[field][key] = now;
  }
}

function setCountEntry(g, itemId, n, now = Date.now()) {
  if (n > 0) g.counts[itemId] = n;
  else delete g.counts[itemId];
  g.countsAt[itemId] = now;
}

export function setChecked(gameId, itemId, on) {
  const g = mut(gameId);
  setTimed(g, 'checked', itemId, on);
  g.lastPlayed = Date.now();
  commit(gameId);
}

export function setCount(gameId, itemId, value, max) {
  const g = mut(gameId);
  const cap = Number.isFinite(max) ? max : Infinity;
  const n = Math.max(0, Math.min(cap, Math.floor(Number(value) || 0)));
  setCountEntry(g, itemId, n);
  g.lastPlayed = Date.now();
  commit(gameId);
  return n;
}

/**
 * Mark several items done in one save (cascading ticks). items: content
 * items; counters are filled to their target. at: when they were done, for
 * things done before he started tracking (so they don't count as done this
 * session); never earlier than the item's last untick, so sync keeps the tick.
 */
export function markDone(gameId, items, { at = null } = {}) {
  const g = mut(gameId);
  const now = Date.now();
  for (const it of items) {
    const t = at ? Math.min(now, Math.max(at, (g.off.checked[it.id] || 0) + 1, (g.countsAt[it.id] || 0) + 1)) : now;
    if (it.type === 'counter') setCountEntry(g, it.id, it.target, t);
    else setTimed(g, 'checked', it.id, true, t);
  }
  g.lastPlayed = now;
  commit(gameId);
}

/** The saved state of some items, to put back exactly with restoreItems (Undo). */
export function snapshotItems(gameId, ids) {
  const g = game(gameId);
  return ids.map((id) => ({ id, checked: g.checked[id] ?? null, count: g.counts[id] ?? null }));
}

/** Undo: puts the items back as snapshotted. It is a new change, so it is stamped now (and wins on other devices). */
export function restoreItems(gameId, snap) {
  const g = mut(gameId);
  const now = Date.now();
  for (const s of snap) {
    if (!!s.checked !== !!g.checked[s.id]) setTimed(g, 'checked', s.id, !!s.checked, now);
    if ((s.count || 0) !== (g.counts[s.id] || 0)) setCountEntry(g, s.id, s.count || 0, now);
  }
  commit(gameId);
}

export function setPinned(gameId, itemId, on) {
  const g = mut(gameId);
  setTimed(g, 'pinned', itemId, on);
  commit(gameId);
}

export function setStep(gameId, guideId, stepId, on) {
  const g = mut(gameId);
  const now = Date.now();
  const m = g.steps[guideId] || (g.steps[guideId] = {});
  const o = g.off.steps[guideId] || (g.off.steps[guideId] = {});
  if (on) {
    m[stepId] = now;
    delete o[stepId];
  } else {
    delete m[stepId];
    o[stepId] = now;
  }
  if (!Object.keys(m).length) delete g.steps[guideId];
  if (!Object.keys(o).length) delete g.off.steps[guideId];
  g.lastPlayed = now;
  commit(gameId);
}

export function clearSteps(gameId, guideId) {
  const g = mut(gameId);
  const now = Date.now();
  const o = g.off.steps[guideId] || (g.off.steps[guideId] = {});
  for (const stepId of Object.keys(g.steps[guideId] || {})) o[stepId] = now;
  if (!Object.keys(o).length) delete g.off.steps[guideId];
  delete g.steps[guideId];
  commit(gameId);
}

export function setNote(gameId, note) {
  const g = mut(gameId);
  if (g.note === note) return;
  g.note = String(note).slice(0, 20000);
  g.noteAt = Date.now();
  g.lastPlayed = Date.now();
  commit(gameId);
}

/** status: one of the status values, or null to follow games/index.json. */
export function setStatus(gameId, status) {
  const g = mut(gameId);
  g.status = status ? normStatus(status) : null;
  commit(gameId);
}

/** Star a checklist group (e.g. a gun you use) so it is listed first. key = "<sectionId>/<groupId>". */
export function setStarred(gameId, key, on) {
  const g = mut(gameId);
  setTimed(g, 'starred', key, on);
  commit(gameId);
}

/** Remember where the player was (last map/section opened, last guide followed). */
export function setPlace(gameId, { section, guide } = {}) {
  const cur = game(gameId);
  const nextSection = section === undefined ? cur.lastSection : shortId(section);
  const nextGuide = guide === undefined ? cur.lastGuide : shortId(guide);
  if (nextSection === cur.lastSection && nextGuide === cur.lastGuide) return;
  const g = mut(gameId);
  g.lastSection = nextSection;
  g.lastGuide = nextGuide;
  commit(gameId);
}

/** Open world: where he is in the story ({ n, pct, typed, at }), or null to clear it. */
export function setStage(gameId, stage) {
  const g = mut(gameId);
  g.stage = cleanStage(stage);
  g.stageAt = Date.now();
  g.lastPlayed = Date.now();
  commit(gameId);
}

/**
 * Open world: how he feels about a kind of activity: "love", "no" or "ok"
 * (his own neutral, which beats the game file's "pref"); null = not chosen
 * (the file's "pref", if any, applies).
 */
export function setPref(gameId, activityId, value) {
  const g = mut(gameId);
  if (value === 'love' || value === 'no' || value === 'ok') g.prefs[activityId] = value;
  else delete g.prefs[activityId];
  g.prefsAt[activityId] = Date.now();
  commit(gameId);
}

/** Open world: "not for me" (never suggested again; still in the lists). */
export function setSkipped(gameId, itemId, on) {
  const g = mut(gameId);
  setTimed(g, 'skipped', itemId, on);
  commit(gameId);
}

/** Empty this game's progress, here and (through "base") on every synced device. */
export function resetGame(gameId) {
  state.games[gameId] = emptyGame();
  state.games[gameId].base = Date.now();
  commit(gameId);
}

// Backup ---------------------------------------------------------------------

export function exportData() {
  return {
    app: APP_ID,
    kind: 'progress-backup',
    schema: SCHEMA,
    exportedAt: new Date().toISOString(),
    games: state.games,
  };
}

/** Check a parsed backup file. → { ok, state, count, exportedAt } or { ok: false, error } */
export function parseBackup(obj) {
  if (!isObj(obj)) return { ok: false, error: "This file isn't a Game Tracker backup." };
  if (obj.app && obj.app !== APP_ID) return { ok: false, error: 'This file is from a different app.' };
  if (!isObj(obj.games)) return { ok: false, error: "This file doesn't contain any game progress." };
  const clean = cleanState(obj);
  return {
    ok: true,
    state: clean,
    count: Object.keys(clean.games).length,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : null,
  };
}

export function replaceAll(cleanedState) {
  // A restored backup is the newest word on every game, also for sync
  // ("base": other devices' entries from before now are dropped): games the
  // backup doesn't have are emptied rather than left to come back.
  const now = Date.now();
  for (const id of Object.keys(state.games)) if (!cleanedState.games[id]) cleanedState.games[id] = emptyGame();
  for (const g of Object.values(cleanedState.games)) {
    g.base = now;
    g.at = now;
  }
  state = cleanedState;
  save();
  emit({ type: 'import' });
}

// Sync (js/sync.js) -------------------------------------------------------------

/** All saved progress, as sent to the sync server. */
export const allGames = () => state.games;

// Saves from before sync existed carry no "at": their last activity stands in.
const freshness = (g) => g.at || Math.max(g.lastPlayed || 0, g.noteAt || 0);

const keysOf = (...maps) => new Set(maps.flatMap((m) => Object.keys(m || {})));

/** One timed map: per key, the newest of "set" (on) and "removed" (off) wins; a tie keeps it set. */
function mergeTimed(a, b, onA, offA, onB, offB, live) {
  const on = {};
  const off = {};
  for (const k of keysOf(onA, offA, onB, offB)) {
    const t1 = Math.max(live(a, onA?.[k]) ? onA[k] : 0, live(b, onB?.[k]) ? onB[k] : 0);
    const t0 = Math.max(live(a, offA?.[k]) ? offA[k] : 0, live(b, offB?.[k]) ? offB[k] : 0);
    if (t1 && t1 >= t0) on[k] = t1;
    else if (t0) off[k] = t0;
  }
  return { on, off };
}

/**
 * Two copies of one game's progress → one, entry by entry: for each tick,
 * count, step, pin, star, "not for me", activity pick, the note and the stage,
 * the change made last wins. Entries saved before change times existed use
 * their copy's last activity. A copy older than the other's reset or restored
 * backup ("base") only brings what changed after it.
 */
export function mergeGame(a, b) {
  const W = Math.max(a.base || 0, b.base || 0);
  const live = (copy, t) => !!t && ((copy.base || 0) === W || t > W);
  const legacy = (copy) => freshness(copy) || 1;
  const m = emptyGame();
  m.base = W || null;
  for (const f of TIMED) {
    const r = mergeTimed(a, b, a[f], a.off[f], b[f], b.off[f], live);
    m[f] = r.on;
    m.off[f] = r.off;
  }
  for (const gid of keysOf(a.steps, a.off.steps, b.steps, b.off.steps)) {
    const r = mergeTimed(a, b, a.steps[gid], a.off.steps[gid], b.steps[gid], b.off.steps[gid], live);
    if (Object.keys(r.on).length) m.steps[gid] = r.on;
    if (Object.keys(r.off).length) m.off.steps[gid] = r.off;
  }
  // Value maps with a change time per key (a missing value with a time = cleared then).
  const values = (field, times, tieBigger) => {
    for (const k of keysOf(a[field], a[times], b[field], b[times])) {
      const ta = a[times][k] || (a[field][k] != null ? legacy(a) : 0);
      const tb = b[times][k] || (b[field][k] != null ? legacy(b) : 0);
      const la = live(a, ta) ? ta : 0;
      const lb = live(b, tb) ? tb : 0;
      if (!la && !lb) continue;
      let win = la > lb ? a : lb > la ? b : null;
      if (!win) win = tieBigger && (b[field][k] || 0) > (a[field][k] || 0) ? b : a;
      if (win[field][k] != null) m[field][k] = win[field][k];
      m[times][k] = Math.max(la, lb);
    }
  };
  values('counts', 'countsAt', true);
  values('prefs', 'prefsAt', false);
  // The stage and the note: the one set last.
  const stA = live(a, a.stageAt || a.stage?.at) ? a.stageAt || a.stage?.at : 0;
  const stB = live(b, b.stageAt || b.stage?.at) ? b.stageAt || b.stage?.at : 0;
  if (stA || stB) {
    const win = stB > stA ? b : a;
    m.stage = win.stage ? { ...win.stage } : null;
    m.stageAt = win.stageAt || null;
  }
  const nA = live(a, a.noteAt) ? a.noteAt : 0;
  const nB = live(b, b.noteAt) ? b.noteAt : 0;
  if (nA || nB) {
    const win = nB > nA ? b : a;
    m.note = win.note;
    m.noteAt = win.noteAt;
  }
  // No change time of their own: from the copy that changed last.
  const fA = live(a, freshness(a)) ? freshness(a) : 0;
  const fB = live(b, freshness(b)) ? freshness(b) : 0;
  const newer = fB > fA ? b : a;
  m.status = newer.status;
  m.lastSection = newer.lastSection;
  m.lastGuide = newer.lastGuide;
  m.lastPlayed = Math.max(a.lastPlayed || 0, b.lastPlayed || 0) || null;
  m.at = Math.max(a.at || 0, b.at || 0) || null;
  return m;
}

/** JSON with object keys sorted, to compare two copies. */
const canon = (v) => JSON.stringify(v, (k, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : x));

/**
 * Merge the server's copy into this device, game by game and entry by entry
 * (mergeGame), so a tick made on one device is never lost because the other
 * changed something later. → { changed: this device took something,
 * needsPush: this device has something the server lacks }.
 */
export function mergeRemote(remoteGames) {
  const remote = cleanState({ games: remoteGames }).games;
  let changed = false;
  let needsPush = false;
  for (const id of new Set([...Object.keys(state.games), ...Object.keys(remote)])) {
    const l = state.games[id];
    const r = remote[id];
    if (!r) {
      needsPush = true;
      continue;
    }
    if (!l) {
      state.games[id] = r;
      changed = true;
      continue;
    }
    const m = mergeGame(l, r);
    const mc = canon(m);
    if (mc !== canon(l)) {
      state.games[id] = m;
      changed = true;
    }
    if (mc !== canon(r)) needsPush = true;
  }
  if (changed) {
    save();
    emit({ type: 'sync' });
  }
  return { changed, needsPush };
}

// Small app metadata (not part of backups) ----------------------------------

export function getMeta() {
  try {
    const m = JSON.parse(readKey(META_KEY) || '{}');
    return isObj(m) ? m : {};
  } catch {
    return {};
  }
}

export function setMeta(patch) {
  writeKey(META_KEY, JSON.stringify({ ...getMeta(), ...patch }));
}

// Another tab changed the saved progress: reload it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY || e.key === null) {
      load();
      emit({ type: 'external' });
    }
  });
}
