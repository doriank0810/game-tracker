// Progress maths. Pure functions: (normalized game content, saved progress
// for that game) → answers. Saved ids that no longer exist in the content
// are simply never looked up, so they are ignored.
import { missionHash, normalizeMissionName, withoutArticle } from './util.js';

export function countValue(gp, item) {
  const v = gp.counts?.[item.id];
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(item.target || 0, Math.floor(v)));
}

export function isDone(gp, item) {
  if (item.type === 'counter') return countValue(gp, item) >= item.target;
  return !!gp.checked?.[item.id];
}

/** { done, total, pct } for a list of items. pct only reaches 100 when all are done. */
export function tally(gp, items) {
  let done = 0;
  for (const it of items) if (isDone(gp, it)) done++;
  const total = items.length;
  return { done, total, pct: total ? Math.floor((done / total) * 100) : 0 };
}

/**
 * The "next session" list: pinned unfinished items first (in the order they
 * were pinned), then unfinished items sorted by priority (lower = sooner;
 * items without a priority come after those with one), then file order.
 */
export function nextItems(game, gp, max = 5) {
  const pinnedIds = Object.entries(gp.pinned || {})
    .filter(([id]) => game.byId.has(id))
    .sort((a, b) => a[1] - b[1])
    .map(([id]) => id);
  const out = [];
  const taken = new Set();
  for (const id of pinnedIds) {
    const item = game.byId.get(id);
    if (isDone(gp, item)) continue;
    out.push({ item, pinned: true });
    taken.add(id);
  }
  if (out.length >= max) return out;
  const rest = game.items.filter((it) => !taken.has(it.id) && !isDone(gp, it));
  const pr = (it) => (it.priority == null ? Infinity : it.priority);
  rest.sort((a, b) => {
    const pa = pr(a);
    const pb = pr(b);
    if (pa !== pb) return pa < pb ? -1 : 1;
    return a.order - b.order;
  });
  for (const item of rest.slice(0, max - out.length)) out.push({ item, pinned: false });
  return out;
}

/** First unfinished item in file order ("where you are up to"). */
export function firstOpen(game, gp) {
  return game.items.find((it) => !isDone(gp, it)) || null;
}

export function effectiveStatus(baseStatus, gp) {
  return gp.status || baseStatus || 'not-started';
}

// Walkthrough steps --------------------------------------------------------

export function stepDone(gp, guide, step) {
  return !!gp.steps?.[guide.id]?.[step.id];
}

export function guideTally(gp, guide) {
  let done = 0;
  for (const s of guide.steps) if (stepDone(gp, guide, s)) done++;
  const total = guide.steps.length;
  return { done, total, pct: total ? Math.floor((done / total) * 100) : 0 };
}

/** Index of the first unticked step, or -1 when every step is ticked. */
export function firstOpenStep(gp, guide) {
  return guide.steps.findIndex((s) => !stepDone(gp, guide, s));
}

// Guides as things to do ------------------------------------------------------

export const isWalk = (guide) => guide.kind === 'walkthrough' && guide.steps.length > 0;

/**
 * 'done'    every step ticked
 * 'covered' not every step ticked, but every linked checklist item is
 * 'started' some steps ticked
 * 'new'     nothing yet ('page' for reference pages)
 */
export function guideState(gp, guide) {
  if (!isWalk(guide)) return 'page';
  const t = guideTally(gp, guide);
  if (t.done === t.total) return 'done';
  const linked = (guide.items || []).filter((it) => it.type === 'check');
  if (linked.length && linked.every((it) => isDone(gp, it))) return 'covered';
  return t.done ? 'started' : 'new';
}

const open = (gp, g) => {
  const s = guideState(gp, g);
  return s === 'started' || s === 'new';
};

/** First unfinished walkthrough in `list`, preferring ones after `after`. */
export function nextGuideIn(gp, list, after = null) {
  const walks = list.filter(isWalk);
  const i = after ? walks.indexOf(after) : -1;
  return walks.slice(i + 1).find((g) => open(gp, g)) || walks.slice(0, Math.max(0, i)).find((g) => open(gp, g)) || null;
}

/** The unfinished walkthrough with the most recently ticked step. */
export function recentGuide(game, gp) {
  let best = null;
  let bestAt = 0;
  for (const [gid, steps] of Object.entries(gp.steps || {})) {
    const g = game.guideById.get(gid);
    if (!g || !open(gp, g)) continue;
    for (const [sid, at] of Object.entries(steps)) {
      if (at > bestAt && g.stepById.has(sid)) {
        best = g;
        bestAt = at;
      }
    }
  }
  return best;
}

/**
 * Where to pick up in a "maps" game → { section, guide } (guide may be null:
 * "back to this map"), or null when there's nothing to continue.
 */
export function whereToContinue(game, gp) {
  const secById = (id) => game.sections.find((s) => s.id === id) || null;
  const last = gp.lastGuide ? game.guideById.get(gp.lastGuide) : null;
  if (last && open(gp, last)) return { section: secById(last.sectionId), guide: last };
  const recent = recentGuide(game, gp);
  const lastSec = secById(gp.lastSection) || (last && secById(last.sectionId));
  if (recent && (!lastSec || recent.sectionId === lastSec.id)) return { section: secById(recent.sectionId), guide: recent };
  if (lastSec) return { section: lastSec, guide: nextGuideIn(gp, lastSec.guides || [], last) };
  if (recent) return { section: secById(recent.sectionId), guide: recent };
  return null;
}

// Open world (layout "openworld"): the story stage and what it unlocks ------
//
// gp.stage = { n, pct, typed, at }: n = story missions done (a position in
// game.story.missions), pct = the story % he typed, typed = the mission
// name as he typed it, at = when he last set it. Either n or pct can be null.

/** Position (1-based) of the story mission with this name, or 0. Tries the name without a leading "The"/"A" too. */
export function missionPosition(game, typed) {
  const byHash = game.story?.byHash;
  if (!byHash || !String(typed ?? '').trim()) return 0;
  for (const name of [typed, withoutArticle(typed)]) {
    if (!normalizeMissionName(name)) continue;
    const p = byHash.get(missionHash(name));
    if (p) return p;
  }
  return 0;
}

/**
 * Where he is → { n, pct, known, set, typed, at, total, finished }.
 *   n    story missions done: the saved n; else the number of missions whose
 *        pct is at most his %; else 0
 *   pct  story %: the saved pct; else mission n's pct; else 0
 *   known  n was saved (by name or "I did it"), not worked out from the %
 */
export function stageFrom(game, st) {
  const ms = game.story?.missions || [];
  const total = ms.length;
  let n = 0;
  let known = false;
  if (st && Number.isInteger(st.n)) {
    n = Math.max(0, Math.min(total, st.n));
    known = true;
  } else if (st && typeof st.pct === 'number') {
    n = ms.filter((m) => m.pct <= st.pct + 1e-9).length;
  }
  const pct = st && typeof st.pct === 'number' ? st.pct : n > 0 ? ms[n - 1].pct : 0;
  return { n, pct, known, set: !!st, typed: st?.typed || '', at: st?.at || 0, total, finished: total > 0 && n >= total };
}

export const stageOf = (game, gp) => stageFrom(game, gp?.stage || null);

/** The story gate of an item (with its group's), group or guide → { n, pct }. */
export function gateOf(thing) {
  const g = thing.group;
  return {
    n: Math.max(thing.after || 0, g?.after || 0),
    pct: Math.max(thing.afterPct || 0, g?.afterPct || 0),
  };
}

export function unlockedAt(stage, thing) {
  const g = gateOf(thing);
  return stage.n >= g.n && stage.pct + 1e-9 >= g.pct;
}

/** Can he see it yet? Always true outside open-world games. */
export function isUnlocked(game, gp, thing) {
  if (game.layout?.type !== 'openworld') return true;
  return unlockedAt(stageOf(game, gp), thing);
}

/** An item with "before": it can no longer be done once that many missions are done. */
export const expiredAt = (stage, item) => item.before != null && stage.n >= item.before;

export function isExpired(game, gp, item) {
  if (game.layout?.type !== 'openworld') return false;
  return expiredAt(stageOf(game, gp), item);
}

/** Still open, but it goes away within the next 3 story missions. */
export const leavingSoon = (stage, item) => item.before != null && stage.n < item.before && item.before - stage.n <= 3;

/**
 * How he feels about an activity: "love", "no" or null (OK). His own pick
 * wins (including "ok", back to neutral); until he picks, the game file's
 * "pref" for that activity.
 */
export function prefOf(game, gp, activityId) {
  if (!activityId) return null;
  const own = gp.prefs?.[activityId];
  if (own === 'love' || own === 'no') return own;
  if (own === 'ok') return null;
  return game.activityById?.get(activityId)?.pref || null;
}

/**
 * Its walkthrough is finished and it ticks itself from it ("autoComplete",
 * the default): as good as done, even when the tick itself never landed
 * (the last steps were ticked on another device and arrived by sync).
 */
export function walkFinished(game, gp, item) {
  if (!item.guide || item.type !== 'check' || item.autoComplete === false) return false;
  const g = (game.full || game).guideById?.get(item.guide);
  return !!g && isWalk(g) && guideTally(gp, g).done === g.steps.length;
}

/** Done, or as good as done (walkFinished): never suggested, never offered as "already done". */
export const isSettled = (game, gp, item) => isDone(gp, item) || walkFinished(game, gp, item);

/**
 * What could be suggested now: unlocked, not expired, not done, not skipped
 * ("not for me"), activity not set to "no"; with a focus, only that activity.
 * Never "inStory" pickups (see storyHints).
 */
export function suggestionPool(game, gp, { focus = null } = {}) {
  const s = stageOf(game, gp);
  return game.items.filter(
    (it) =>
      !it.inStory &&
      unlockedAt(s, it) &&
      !expiredAt(s, it) &&
      !isSettled(game, gp, it) &&
      !gp.skipped?.[it.id] &&
      prefOf(game, gp, it.activity) !== 'no' &&
      (!focus || it.activity === focus)
  );
}

const VALUE_SCORE = { 1: 30, 2: 20, 3: 10 };
export const VARIETY_SLOTS = 6;

/**
 * Suggestions, best first:
 *   1. pinned (in the order pinned)
 *   2. "leaving soon" (closest "before" first)
 *   3. "first" items (quick one-time things, file order)
 *   4. don't-miss items (value 1) that have a "before" (nearest first):
 *      missables come before anything he merely loves
 *   5. the rest by score = value (1 → 30, 2 → 20, 3 → 10) + 25 when he loves
 *      its activity; among equal scores, items with a "before" first
 *      (nearest first), then file order.
 * Without a focus, at most 2 from the same group among the first 6 (groups
 * 1 to 4 count but are never pushed down). max: how many (0 = all).
 */
export function suggestions(game, gp, { focus = null, max = VARIETY_SLOTS } = {}) {
  const s = stageOf(game, gp);
  const pool = suggestionPool(game, gp, { focus });
  const pinAt = (it) => gp.pinned?.[it.id] || 0;
  const pinned = pool.filter(pinAt).sort((a, b) => pinAt(a) - pinAt(b));
  const soon = pool.filter((it) => !pinAt(it) && leavingSoon(s, it)).sort((a, b) => a.before - b.before || a.order - b.order);
  const open = pool.filter((it) => !pinAt(it) && !leavingSoon(s, it));
  const firsts = open.filter((it) => it.first).sort((a, b) => a.order - b.order);
  const missable = (it) => !it.first && it.value === 1 && it.before != null;
  const missables = open.filter(missable).sort((a, b) => a.before - b.before || a.order - b.order);
  const score = (it) => (VALUE_SCORE[it.value] ?? 20) + (prefOf(game, gp, it.activity) === 'love' ? 25 : 0);
  // Items without a "before" sort after those with one (Infinity - Infinity is NaN, read as a tie).
  const deadline = (it) => (it.before != null ? it.before : Infinity);
  const rest = open
    .filter((it) => !it.first && !missable(it))
    .sort((a, b) => score(b) - score(a) || deadline(a) - deadline(b) || a.order - b.order);
  let ranked = [...pinned, ...soon, ...firsts, ...missables, ...rest];
  if (!focus) {
    const urgent = new Set([...pinned, ...soon, ...firsts, ...missables]);
    const first = [];
    const later = [];
    const perGroup = new Map();
    for (const it of ranked) {
      const k = it.group.key;
      const c = perGroup.get(k) || 0;
      if (first.length < VARIETY_SLOTS && (urgent.has(it) || c < 2)) {
        first.push(it);
        perGroup.set(k, c + 1);
      } else later.push(it);
    }
    ranked = [...first, ...later];
  }
  return max ? ranked.slice(0, max) : ranked;
}

/**
 * "inStory" pickups to offer now (found only inside an upcoming story
 * mission): unlocked, not expired, not done, not skipped. They come from the
 * whole game, since lists leave them out until they're ticked. File order.
 */
export function storyHints(game, gp) {
  const full = game.full || game;
  const s = stageOf(full, gp);
  return full.items.filter((it) => it.inStory && unlockedAt(s, it) && !expiredAt(s, it) && !isSettled(full, gp, it) && !gp.skipped?.[it.id]);
}

/** Items ticked since he last set his stage (or moved the story on). */
export function tickedSinceStage(game, gp) {
  const since = gp.stage?.at || 0;
  let n = 0;
  for (const it of game.items) {
    const t = gp.checked?.[it.id];
    if (t && t > since) n++;
  }
  return n;
}

/**
 * Is it a good time to do the next story mission? Yes when nothing open is
 * "leaving soon" and (no "don't miss" item is open, or he ticked 3+ things
 * since his last stage update, or there is nothing left to suggest).
 * Never once the story is finished or when the game has no story.
 */
export function storyReady(game, gp) {
  const s = stageOf(game, gp);
  if (!s.total || s.finished) return false;
  const pool = suggestionPool(game, gp);
  if (pool.some((it) => leavingSoon(s, it))) return false;
  if (!pool.length || !pool.some((it) => it.value === 1)) return true;
  return tickedSinceStage(game, gp) >= 3;
}

/** How many items (or guides) are still hidden at this stage (an anonymous count; "inStory" pickups never count). */
export function lockedCount(game, gp, list = (game.full || game).items) {
  const s = stageOf(game, gp);
  return list.filter((t) => !t.inStory && !unlockedAt(s, t)).length;
}

/** How many items a stage change reveals (shown as "12 new things to do"; "inStory" pickups never count). */
export function newlyUnlocked(game, fromStage, toStage) {
  const a = stageFrom(game, fromStage);
  const b = stageFrom(game, toStage);
  return (game.full || game).items.filter((it) => !it.inStory && unlockedAt(b, it) && !unlockedAt(a, it)).length;
}

/**
 * The stage he enters in the stage sheet → { stage, unknownName }. The typed
 * name is looked up by hash; found: its position (and, with no % given, that
 * mission's %). Not found (unknownName): the % alone, or a null stage when
 * there's no % either.
 */
export function stageFromInput(game, { typed = '', pct = null }, now = Date.now()) {
  const name = String(typed ?? '').trim().slice(0, 120);
  const p = typeof pct === 'number' && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : null;
  const pos = name ? missionPosition(game, name) : 0;
  if (pos) return { unknownName: false, stage: { n: pos, pct: p ?? game.story.missions[pos - 1].pct, typed: name, at: now } };
  return { unknownName: !!name, stage: p == null ? null : { n: null, pct: p, typed: '', at: now } };
}

/** "I did it": one more story mission done (null when n isn't known or the story is finished). */
export function nextStage(game, gp, now = Date.now()) {
  const s = stageOf(game, gp);
  if (!s.known || s.finished) return null;
  const n = s.n + 1;
  return { n, pct: game.story.missions[n - 1].pct, typed: '', at: now };
}

/**
 * The game as he may see it at his stage: only unlocked items (in groups
 * and sections that still have some), unlocked guides, and every list and
 * lookup built from them. Every page reads this (js/data.js hands it out as
 * entry.game), so nothing gated can be shown by a page that forgets to check.
 * Other layouts: the game itself.
 *   - expired and not ticked: out of every list; kept in group.gone (shown
 *     greyed on the group page, under "No longer available") and in byId
 *   - "inStory" pickups: left out until ticked (expired and not ticked: never
 *     shown); never in the locked counts
 * Extra fields: full (the whole game), stage, lockedItems, lockedGuides;
 * on groups: locked, gone.
 */
export function visibleGame(game, gp) {
  const full = game.full || game;
  if (full.layout?.type !== 'openworld') return full;
  const s = stageOf(full, gp);
  // Ticks matter too: a ticked pickup or expired item shows again.
  const ticked = full.items.filter((it) => (it.inStory || expiredAt(s, it)) && isDone(gp, it)).map((it) => it.id);
  const key = `${s.n}|${s.pct}|${ticked.join(',')}`;
  if (full._view && full._view.key === key) return full._view.game;
  const v = Object.create(full);
  const sections = [];
  const items = [];
  const byId = new Map();
  const groupByKey = new Map();
  let lockedItems = 0;
  for (const sec of full.sections) {
    const s2 = Object.create(sec);
    s2.groups = [];
    s2.items = [];
    s2.locked = 0;
    for (const g of sec.groups) {
      const g2 = Object.create(g);
      g2.section = s2;
      g2.items = [];
      g2.gone = [];
      g2._lad = null; // its own picture-grid layout, from the visible items only
      g2.locked = 0;
      for (const it of g.items) {
        if (!unlockedAt(s, it)) {
          if (!it.inStory) g2.locked++;
          continue;
        }
        const done = isDone(gp, it);
        if (it.inStory && !done) continue;
        const i2 = Object.create(it);
        i2.group = g2;
        i2.section = s2;
        i2.expired = expiredAt(s, it);
        byId.set(it.id, i2);
        if (i2.expired && !done) {
          g2.gone.push(i2);
          continue;
        }
        g2.items.push(i2);
        s2.items.push(i2);
        items.push(i2);
      }
      lockedItems += g2.locked;
      s2.locked += g2.locked;
      if (!g2.items.length) continue;
      s2.groups.push(g2);
      groupByKey.set(g.key, g2);
    }
    if (s2.groups.length) sections.push(s2);
  }
  const guides = [];
  const guideById = new Map();
  for (const g of full.guides) {
    if (!unlockedAt(s, g)) continue;
    const g2 = Object.create(g);
    g2.items = items.filter((it) => it.guide === g.id);
    guides.push(g2);
    guideById.set(g.id, g2);
  }
  for (const s2 of sections) s2.guides = (s2.guides || []).map((g) => guideById.get(g.id)).filter(Boolean);
  Object.assign(v, {
    full,
    stage: s,
    sections,
    items,
    byId,
    groupByKey,
    guides,
    guideById,
    lockedItems,
    lockedGuides: full.guides.length - guides.length,
    _tabs: null,
  });
  full._view = { key, game: v };
  return v;
}
