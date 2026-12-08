// Open-world games (layout "openworld"): the Play tab, a "what's worth doing
// this session" advisor. He says where he is in the story (story % and/or
// the last story mission he finished, matched by hash: game files hold no
// mission names, so none can ever be shown), and it suggests optional
// things unlocked at that point, filtered by the activities he likes, and
// says when to go and do the next story mission.
//
// Everything here reads entry.game, the game as he may see it at his stage
// (js/progress.js visibleGame), so nothing gated can be named. The one
// exception: "inStory" pickups (found only inside an upcoming story mission),
// which only show behind the closed "Hints for upcoming story missions" row.
// Also: the item sheet used by the open-world checklist pages.
//
// Setting up: a game whose file has "story.scan" leads with "Take a picture
// of your screen" (js/scan.js); typing the % and the mission name stays one
// tap away. "Tick what you already did" lists everything open at his stage
// so he can mark, in one pass, what he did before he started tracking.
import * as store from '../store.js';
import { esc, plural, fold, searchTerms, matchesAll } from '../util.js';
import { renderInline } from '../markdown.js';
import {
  stageOf,
  suggestions,
  suggestionPool,
  storyHints,
  storyReady,
  leavingSoon,
  newlyUnlocked,
  nextStage,
  stageFromInput,
  isDone,
  countValue,
  isWalk,
  guideState,
  guideTally,
  firstOpenStep,
  prefOf,
  isSettled,
  visibleGame,
  expiredAt,
  VARIETY_SLOTS,
} from '../progress.js';
import { canScan, openScanSheet } from '../scan.js';
import { gamePage, openSheet, closeSheet, toast, md, mdCtx, emptyBox, laterHTML, picHTML, buzz, guideHref, followHref, followLabel, bindItems } from '../ui.js';
import { icons } from '../icons.js';
import { initials } from '../ladder.js';
import { gameUI } from '../state.js';
import { rerender } from '../router.js';

const reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** 42 → "42", 42.46 → "42.5". */
export const fmtPct = (p) => String(Math.round((Number(p) || 0) * 10) / 10);

const activityOf = (game, item) => (item.activity ? game.activityById.get(item.activity) || null : null);

/**
 * The item's guide as the rest of the app offers it (only when unlocked):
 * a walkthrough → Follow mode ("Follow guide", "Continue at step 4"), a page → "Open guide".
 */
function guideLink(game, item) {
  const guide = item.guide ? game.guideById.get(item.guide) : null;
  if (!guide) return null;
  if (isWalk(guide)) return { guide, walk: true, href: followHref(game, guide), label: followLabel(game, guide), icon: icons.play };
  return { guide, walk: false, href: guideHref(game, guide), label: 'Open guide', icon: icons.book };
}
const inline = (game, s) => renderInline(s, mdCtx(game));

/** Small chips on a card or in the sheet: state, "Don't miss", activity, counter. */
function tagsHTML(game, item, gp) {
  const out = [];
  if (gp.pinned?.[item.id] && !isDone(gp, item)) out.push(`<span class="tag">Pinned</span>`);
  // Story pickups always go with their mission: "leaving soon" would be noise.
  if (!item.inStory && !isDone(gp, item) && leavingSoon(game.stage, item)) out.push('<span class="tag is-soon">Leaving soon</span>');
  if (item.value === 1) out.push('<span class="tag is-key">Don’t miss</span>');
  const act = activityOf(game, item);
  if (act) out.push(`<span class="tag">${esc(act.title)}</span>`);
  if (item.type === 'counter') out.push(`<span class="tag">${countValue(gp, item)}/${item.target}</span>`);
  return out.join('');
}

// Shared actions (Play cards, the item sheet) -----------------------------------------

/** Let a card slide away before the list is redrawn. */
function leave(card, redraw) {
  if (card?.isConnected && !reduced()) {
    card.classList.add('leaving');
    setTimeout(redraw, 200);
  } else redraw();
}

function setDone(game, item, on, { card = null, redraw }) {
  const snap = store.snapshotItems(game.id, [item.id]);
  if (on) store.markDone(game.id, [item]);
  else if (item.type === 'counter') store.setCount(game.id, item.id, 0, item.target);
  else store.setChecked(game.id, item.id, false);
  if (on) buzz();
  leave(card, redraw);
  toast(on ? `Done: ${item.title}` : `${item.title}: not done`, {
    action: 'Undo',
    ms: 8000,
    onAction: () => {
      store.restoreItems(game.id, snap);
      redraw();
    },
  });
}

function hideActivity(game, act, redraw) {
  const prev = store.game(game.id).prefs?.[act.id] || null;
  store.setPref(game.id, act.id, 'no');
  redraw();
  toast(`${act.title}: hidden from suggestions`, {
    action: 'Undo',
    onAction: () => {
      store.setPref(game.id, act.id, prev);
      redraw();
    },
  });
}

/** "Not for me": never suggested again (still in the lists). */
function skip(game, item, { card = null, redraw }) {
  store.setSkipped(game.id, item.id, true);
  leave(card, redraw);
  const act = item.inStory ? null : activityOf(game, item);
  toast('Skipped', {
    action: 'Undo',
    onAction: () => {
      store.setSkipped(game.id, item.id, false);
      redraw();
    },
    more: act ? { label: `Hide all ${act.title}`, onAction: () => hideActivity(game, act, redraw) } : null,
  });
}

// The item sheet --------------------------------------------------------------------

/**
 * One item in a sheet: the big picture, where it is, the full detail (clips
 * play inside it), its group, Done / Not for me. onChange runs after any
 * change; card: the Play card it was opened from (slides away on Done).
 */
export function openItemSheet(game, item, { onChange = () => {}, card = null } = {}) {
  const gp = store.game(game.id);
  const done = isDone(gp, item);
  const skipped = !!gp.skipped?.[item.id];
  const gone = !!item.expired && !done;
  const counter = item.type === 'counter';
  const gl = guideLink(game, item);
  const tags = tagsHTML(game, item, gp);
  // With a guide, the guide is the main action and Done comes second.
  const guideBtn = gl ? `<a class="btn big${done ? '' : ' primary'}" href="${gl.href}">${gl.icon}<span>${esc(gl.label)}</span></a>` : '';
  const action = done
    ? `${guideBtn}<button type="button" class="btn big" data-act="sheet-undo">${icons.undo}<span>Mark as not done</span></button>`
    : `${guideBtn}<button type="button" class="btn${gl ? '' : ' primary'} big" data-act="sheet-done">${icons.check}<span>Done</span></button>`;
  let second = '';
  if (!done && !gone) {
    second = skipped
      ? `<button type="button" class="text-btn ow-sheet-skip" data-act="sheet-unskip">Suggest it again</button>`
      : `<button type="button" class="text-btn ow-sheet-skip is-quiet" data-act="sheet-skip">Not for me</button>`;
  }
  const body = openSheet({
    title: item.title,
    html: `<div class="ow-sheet">
      ${item.image ? `<div class="ow-sheet-pic">${picHTML(item.image, { cls: 'pic-169', ph: initials(item.title), alt: item.title, zoom: true })}</div>` : ''}
      <p class="ow-sheet-group">${esc(item.group.title)}${skipped ? ' · Not for me' : ''}</p>
      ${tags ? `<div class="ow-tags">${tags}</div>` : ''}
      ${item.tip ? `<p class="cl-tip ow-sheet-tip">${icons.mapPin}<span>${inline(game, item.tip)}</span></p>` : ''}
      ${item.detail ? `<div class="md md-sheet">${md(game, item.detail)}</div>` : ''}
      ${
        counter
          ? `<div class="item ow-sheet-counter" data-game="${esc(game.id)}" data-id="${esc(item.id)}"><div class="counter">
              <button type="button" class="step-btn" data-act="dec" aria-label="Minus one">${icons.minus}</button>
              <input class="count-in" type="number" inputmode="numeric" pattern="[0-9]*" min="0" max="${item.target}" value="${countValue(gp, item)}" data-act="set" aria-label="Count for ${esc(item.title)}">
              <span class="count-of">/ ${item.target}</span>
              <button type="button" class="step-btn" data-act="inc" aria-label="Plus one">${icons.plus}</button>
            </div></div>`
          : ''
      }
      <div class="ow-sheet-actions">${action}${second}</div>
      ${gl ? `<a class="text-btn ow-sheet-guide" href="${gl.walk ? guideHref(game, gl.guide) : gl.href}">${icons.book}<span>${gl.walk ? 'All steps' : esc(gl.guide.title)}</span></a>` : ''}
    </div>`,
  });
  if (counter) bindItems(body, { onChange: () => onChange() });
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act^="sheet-"]');
    if (!b) return;
    const act = b.dataset.act;
    closeSheet({ animate: true });
    if (act === 'sheet-done') setDone(game, item, true, { card, redraw: onChange });
    else if (act === 'sheet-undo') setDone(game, item, false, { redraw: onChange });
    else if (act === 'sheet-skip') skip(game, item, { card, redraw: onChange });
    else if (act === 'sheet-unskip') {
      store.setSkipped(game.id, item.id, false);
      onChange();
      toast('It can be suggested again');
    }
  });
}

// The stage sheet ---------------------------------------------------------------------

/**
 * "Where you are in the story": a % and/or the name of the last story
 * mission he finished. The name is only hashed and looked up: no names are
 * suggested, completed or hinted at, ever.
 */
export function openStageSheet(game, { typed = '' } = {}) {
  const full = game.full || game;
  const gp = store.game(game.id);
  const s = stageOf(full, gp);
  const hint = full.story?.pctHint || '';
  const body = openSheet({
    title: 'Where you are in the story',
    html: `<form class="ow-form" novalidate>
      ${
        canScan(full)
          ? `<button type="button" class="row-link solo ow-form-scan" data-act="form-scan"><span class="row-icon">${icons.camera}</span><span class="row-main"><span class="row-title">Take a picture of your screen instead</span></span><span class="row-chev">${icons.chevron}</span></button>`
          : ''
      }
      <label class="field-label" for="ow-pct">Story %</label>
      <div class="ow-pct"><input id="ow-pct" class="ow-input" type="text" inputmode="decimal" autocomplete="off" placeholder="${
        s.set ? esc(fmtPct(s.pct)) : '0 to 100'
      }" enterkeyhint="next"><span class="ow-pct-sign" aria-hidden="true">%</span></div>
      ${hint ? `<p class="ow-help">${esc(hint)}</p>` : ''}
      <label class="field-label" for="ow-typed">Last story mission you finished</label>
      <input id="ow-typed" class="ow-input" type="text" maxlength="120" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" value="${esc(typed)}">
      <p class="ow-help">Type its name the way the game shows it. Nothing about the story is ever shown here.</p>
      <p class="ow-error" role="alert" hidden></p>
      <button type="submit" class="btn primary big ow-save">Save</button>
    </form>`,
  });
  const form = body.querySelector('form');
  const pctIn = body.querySelector('#ow-pct');
  const nameIn = body.querySelector('#ow-typed');
  const err = body.querySelector('.ow-error');
  const fail = (msg) => {
    err.textContent = msg;
    err.hidden = false;
  };
  pctIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      nameIn.focus();
    }
  });
  body.querySelector('[data-act="form-scan"]')?.addEventListener('click', () => {
    closeSheet();
    scanSheet(game);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = pctIn.value.trim().replace(',', '.').replace(/\s*%$/, '');
    let pct = null;
    if (raw) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) return fail('Story % is a number from 0 to 100.');
      pct = n;
    }
    const name = nameIn.value.trim();
    if (pct == null && !name) return fail('Give your story %, the last mission you finished, or both.');
    const r = stageFromInput(full, { typed: name, pct });
    if (!r.stage) return fail('No mission with that name. Check the spelling, or give your story % instead.');
    const before = store.game(game.id).stage;
    const gained = newlyUnlocked(full, before ? { ...before } : null, r.stage);
    store.setStage(game.id, r.stage);
    buzz();
    closeSheet({ animate: true });
    rerender();
    if (r.unknownName) {
      toast(`No mission with that name, so I'm going by ${fmtPct(r.stage.pct)}%.`, {
        action: 'Edit',
        onAction: () => openStageSheet(game, { typed: name }),
      });
    } else toast(gained ? `${plural(gained, 'new thing')} to do` : 'Saved');
    // First time he says where he is: straight on to what he already did
    // (not when the name didn't match: the toast's Edit must stay reachable;
    // the row on Play offers it once he's sorted that out).
    if (!before && !r.unknownName) openCatchUp(game, { first: true });
  });
}

/** The picture flow, wired to the typed sheet and, the first time, to "Tick what you already did". */
function scanSheet(game) {
  openScanSheet(game, {
    onManual: () => openStageSheet(game),
    onSaved: ({ first }) => first && openCatchUp(game, { first: true }),
  });
}

/** "I did it": the next story mission is done. Reveals nothing; Undo puts the stage back. */
function didIt(game) {
  const full = game.full || game;
  const gp = store.game(game.id);
  const ns = nextStage(full, gp);
  if (!ns) {
    // Only a % is known, not which mission he's on: ask.
    openStageSheet(game);
    return;
  }
  const prev = gp.stage ? { ...gp.stage } : null;
  const gained = newlyUnlocked(full, prev, ns);
  store.setStage(game.id, ns);
  buzz();
  rerender();
  toast(`Story moved on${gained ? ` · ${plural(gained, 'new thing')} to do` : ''}`, {
    action: 'Undo',
    onAction: () => {
      store.setStage(game.id, prev);
      rerender();
    },
  });
}

// What I like -----------------------------------------------------------------------

const PREFS = [
  ['love', 'Love'],
  ['', 'OK'],
  ['no', 'Never'],
];

/** Love / OK / Never per activity. Only activities with something unlocked (or already set) are listed. */
function openLikesSheet(game, onDone) {
  const gp = store.game(game.id);
  const list = game.activities.filter((a) => game.items.some((it) => it.activity === a.id) || gp.prefs?.[a.id]);
  let changed = false;
  const rowHTML = (a) => {
    // His own pick, else the game file's starting "pref"; OK is "".
    const v = prefOf(game, gp, a.id) || '';
    return `<div class="ow-like" data-id="${esc(a.id)}"><span class="ow-like-name">${esc(a.title)}</span>
      <div class="seg ow-seg" role="group" aria-label="${esc(a.title)}">${PREFS.map(
        ([k, label]) => `<button type="button" data-pref="${k}" aria-pressed="${v === k}">${label}</button>`
      ).join('')}</div></div>`;
  };
  const body = openSheet({
    title: 'What I like',
    html: list.length
      ? `<p class="menu-meta">Love puts it first. Never stops suggesting it.</p><div class="ow-likes">${list.map(rowHTML).join('')}</div>`
      : emptyBox('Nothing to choose from yet'),
    onClose: () => changed && onDone(),
  });
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pref]');
    if (!b) return;
    const row = b.closest('.ow-like');
    // His pick is saved as he made it, OK included, so it beats the file's starting "pref".
    store.setPref(game.id, row.dataset.id, b.dataset.pref || 'ok');
    changed = true;
    row.querySelectorAll('[data-pref]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
}

// Tick what you already did ------------------------------------------------------------

/**
 * Everything open at his stage that he hasn't done, by section and group
 * (closed groups with a count, a search box, compact rows with a tick box),
 * so he can mark in one pass what he did before he started tracking. One
 * Save; nothing changes before it. Only what he can already see is listed.
 */
export function openCatchUp(game, { first = false, onDone = () => rerender() } = {}) {
  const full = game.full || game;
  const id = full.id || game.id;
  const gp = store.game(id);
  const view = visibleGame(full, gp);
  const groups = [];
  for (const sec of view.sections) {
    for (const g of sec.groups) {
      const items = g.items.filter((it) => !it.inStory && !it.expired && !isSettled(view, gp, it));
      if (items.length) groups.push({ sec, g, items });
    }
  }
  const byId = new Map(groups.flatMap((x) => x.items.map((it) => [it.id, it])));
  let html;
  if (!groups.length) html = emptyBox('Nothing left to tick at this point in the story');
  else {
    let lastSec = null;
    html = `<p class="menu-meta cu-intro">${
      first ? 'One more thing: tick everything you did before you started using this, so it isn’t suggested.' : 'Tick everything you’ve already done. It won’t be suggested again.'
    }</p>
      <input type="search" class="ow-input cu-q" placeholder="Find by name" aria-label="Find by name" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search">
      <div class="cu-list">`;
    for (const { sec, g, items } of groups) {
      if (sec !== lastSec) {
        html += `<h3 class="cu-sec">${esc(sec.title)}</h3>`;
        lastSec = sec;
      }
      html += `<details class="cu-group" data-key="${esc(g.key)}"><summary class="cu-sum"><span class="cu-sum-title">${esc(g.title)}</span><span class="cu-n" data-n="${items.length}">${items.length}</span><span class="row-chev">${icons.chevronDown}</span></summary>
        <div class="cu-rows">${items
          .map(
            (it) => `<label class="scan-row cu-row" data-s="${esc(fold(it.title))}"><input type="checkbox" class="sr-only" data-id="${esc(it.id)}"><span class="box" aria-hidden="true">${icons.check}</span><span class="scan-row-main"><span class="scan-row-title">${esc(
              it.title
            )}</span>${it.type === 'counter' ? `<span class="scan-row-sub">${countValue(gp, it)} of ${it.target}</span>` : ''}</span></label>`
          )
          .join('')}
        ${items.length > 1 ? `<button type="button" class="text-btn cu-all" data-act="cu-all">Tick all ${items.length}</button>` : ''}</div>
      </details>`;
    }
    html += `</div><p class="cu-none muted small" hidden>Nothing with that name</p>
      <div class="cu-foot"><button type="button" class="btn primary big cu-save" data-act="cu-save" disabled>Tick what you did first</button></div>`;
  }
  const body = openSheet({ title: 'Tick what you already did', cls: 'sheet-tall sheet-catchup', html });
  if (!groups.length) return;
  const save = body.querySelector('.cu-save');
  const ticked = () => [...body.querySelectorAll('.cu-rows input:checked')].map((x) => byId.get(x.dataset.id)).filter(Boolean);
  const refresh = (group) => {
    const groupsToDo = group ? [group] : body.querySelectorAll('.cu-group');
    for (const gEl of groupsToDo) {
      const all = gEl.querySelectorAll('.cu-rows input');
      const on = gEl.querySelectorAll('.cu-rows input:checked').length;
      const n = gEl.querySelector('.cu-n');
      n.textContent = on ? `${on} of ${all.length}` : String(all.length);
      n.classList.toggle('is-on', on > 0);
      const allBtn = gEl.querySelector('.cu-all');
      if (allBtn) allBtn.textContent = on === all.length ? 'Untick all' : `Tick all ${all.length}`;
    }
    const k = ticked().length;
    save.disabled = !k;
    save.textContent = k ? `Mark ${plural(k, 'thing')} as done` : 'Tick what you did first';
  };
  body.addEventListener('change', (e) => {
    if (e.target.matches('.cu-rows input')) refresh(e.target.closest('.cu-group'));
  });
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act^="cu-"]');
    if (!b) return;
    if (b.dataset.act === 'cu-all') {
      const gEl = b.closest('.cu-group');
      const boxes = [...gEl.querySelectorAll('.cu-rows input')];
      const on = !boxes.every((x) => x.checked);
      for (const x of boxes) x.checked = on;
      refresh(gEl);
      return;
    }
    if (b.dataset.act === 'cu-save') {
      const items = ticked();
      if (!items.length) return;
      const snap = store.snapshotItems(id, items.map((it) => it.id));
      // Done before he started tracking: they don't count as done this session.
      store.markDone(id, items, { at: (store.game(id).stage?.at || Date.now()) - 1 });
      buzz();
      closeSheet({ animate: true });
      onDone();
      toast(`${plural(items.length, 'thing')} marked done`, {
        action: 'Undo',
        onAction: () => {
          store.restoreItems(id, snap);
          onDone();
        },
      });
    }
  });
  // Search: only the rows that match, in open groups; clearing it puts the groups back as they were.
  const q = body.querySelector('.cu-q');
  const none = body.querySelector('.cu-none');
  let openBefore = null;
  q.addEventListener('input', () => {
    const terms = searchTerms(q.value);
    const gEls = [...body.querySelectorAll('.cu-group')];
    if (terms.length && !openBefore) openBefore = new Set(gEls.filter((x) => x.open));
    let shown = 0;
    for (const gEl of gEls) {
      let hits = 0;
      for (const row of gEl.querySelectorAll('.cu-row')) {
        const hit = !terms.length || matchesAll(row.dataset.s, terms);
        row.hidden = !hit;
        if (hit) hits++;
      }
      gEl.hidden = !hits;
      if (terms.length) gEl.open = hits > 0;
      shown += hits;
    }
    for (const h of body.querySelectorAll('.cu-sec')) {
      let el = h.nextElementSibling;
      let any = false;
      while (el && !el.matches('.cu-sec')) {
        if (!el.hidden) any = true;
        el = el.nextElementSibling;
      }
      h.hidden = !any;
    }
    none.hidden = shown > 0;
    if (!terms.length && openBefore) {
      for (const gEl of gEls) gEl.open = openBefore.has(gEl);
      openBefore = null;
    }
  });
}

// The Play tab ----------------------------------------------------------------------

function stageHTML(game) {
  const s = game.stage;
  if (!s.set && canScan(game)) {
    return `<section class="cont ow-setup is-scan">
      <span class="cont-title">Where are you in the story?</span>
      <span class="ow-setup-sub">Take a picture of your screen: the pause menu with your story %, and your progress pages if you like. Suggestions follow from there.</span>
      <button type="button" class="btn primary big cont-go" data-act="scan">${icons.camera}<span>Take a picture of your screen</span></button>
      <button type="button" class="text-btn ow-setup-manual" data-act="stage">Type it in instead</button>
    </section>`;
  }
  if (!s.set) {
    return `<button type="button" class="cont ow-setup" data-act="stage">
      <span class="cont-title">Where are you in the story?</span>
      <span class="ow-setup-sub">Your story % or the last story mission you finished. Suggestions follow from there.</span>
      <span class="btn primary big cont-go">${icons.mapPin}<span>Set my place</span></span>
    </button>`;
  }
  const sub = s.typed ? `after “${esc(s.typed)}”` : s.known && s.n ? `${plural(s.n, 'story mission')} done` : '';
  return `<section class="ow-stage">
    <div class="ow-stage-row">
      <div class="ow-stage-text"><span class="ow-stage-pct">Story ${esc(fmtPct(s.pct))}%</span>${sub ? `<span class="ow-stage-sub">${sub}</span>` : ''}</div>
      <button type="button" class="pill-btn" data-act="stage">Update</button>
    </div>
    <span class="strip strip-bar" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, s.pct))}%"></span></span>
    ${canScan(game) ? `<button type="button" class="text-btn ow-stage-scan" data-act="scan">${icons.camera}<span>Update from a picture</span></button>` : ''}
  </section>`;
}

function storyHTML(game, ready) {
  const s = game.stage;
  if (!s.total || !s.set) return '';
  if (s.finished) return `<p class="ow-next"><span>Story finished. Everything left is optional.</span></p>`;
  if (ready) {
    return `<section class="ow-story">
      <h2 class="ow-story-title">Good time to move the story on</h2>
      <p class="ow-story-sub">Do the next story mission on your map, then come back.</p>
      <button type="button" class="btn primary big ow-story-btn" data-act="did-it">${icons.check}<span>I did it</span></button>
    </section>`;
  }
  return `<div class="ow-next"><span>Next story mission: after these</span><button type="button" class="text-btn" data-act="did-it">I did it</button></div>`;
}

function cardHTML(game, item, gp) {
  const tags = tagsHTML(game, item, gp);
  return `<article class="now ow-card" data-id="${esc(item.id)}">
    <button type="button" class="now-head" data-act="open" aria-label="${esc(item.title)}: details">${
      item.image ? picHTML(item.image, { cls: 'pic-sq now-pic', ph: initials(item.title) }) : ''
    }<span class="now-titles"><span class="now-name">${esc(item.title)}</span></span></button>
    <div class="now-main">
      ${item.tip ? `<p class="cl-tip">${icons.mapPin}<span>${inline(game, item.tip)}</span></p>` : ''}
      <div class="ow-card-foot">${tags ? `<span class="ow-tags">${tags}</span>` : ''}<button type="button" class="ow-skip" data-act="skip">Not for me</button></div>
    </div>
    ${sideHTML(game, item)}
  </article>`;
}

/** The card's main button: Done, or the item's guide with a smaller Done under it. */
function sideHTML(game, item) {
  const done = `aria-label="Mark ${esc(item.title)} done">${icons.check}<span>Done</span></button>`;
  const gl = guideLink(game, item);
  if (!gl) return `<button type="button" class="now-side now-done" data-act="done" ${done}`;
  return `<div class="ow-side">
    <a class="now-side ow-go" href="${gl.href}" aria-label="${esc(gl.label)}: ${esc(gl.guide.title)}">${gl.icon}<span>${esc(gl.label)}</span></a>
    <button type="button" class="now-side ow-done2" data-act="done" ${done}
  </div>`;
}

/** A walkthrough he started and hasn't finished: one row on top of Play (the one followed last). */
function progressHTML(game, gp) {
  // A walkthrough whose things are all done (or gone for good) is nothing to continue.
  const full = game.full || game;
  const stillOpen = (g) => {
    const linked = full.items.filter((it) => it.guide === g.id && !it.inStory);
    return !linked.length || linked.some((it) => !isDone(gp, it) && !expiredAt(game.stage, it));
  };
  const started = game.guides.filter((g) => guideState(gp, g) === 'started' && stillOpen(g));
  const g = started.find((x) => x.id === gp.lastGuide) || started[0];
  if (!g) return '';
  const t = guideTally(gp, g);
  return `<a class="row-link solo ow-progress" href="${followHref(game, g)}"><span class="row-icon">${icons.play}</span><span class="row-main"><span class="row-title">${esc(
    g.title
  )}</span><span class="row-sub"><b>In progress</b> · Step ${firstOpenStep(gp, g) + 1} of ${t.total}</span></span><span class="ow-progress-go">Continue</span></a>`;
}

function hintsHTML(game, gp, hints, open) {
  if (!hints.length) return '';
  return `<div class="ow-hints">
    <button type="button" class="row-link solo ow-hints-btn" data-act="hints" aria-expanded="${open}"><span class="row-main"><span class="row-title">Hints for upcoming story missions (${
      hints.length
    })</span><span class="row-sub">Unique pickups inside missions. Opening this reveals small details of those missions.</span></span><span class="row-chev">${icons.chevronDown}</span></button>
    ${open ? `<div class="now-list ow-hint-list">${hints.map((it) => cardHTML(game, it, gp)).join('')}</div>` : ''}
  </div>`;
}

export function renderPlay(ctx, entry) {
  const st = gameUI(entry.game.id);
  let hintsOpen = false; // closed again on every visit, never remembered
  const main = gamePage(ctx, entry, { root: true, tab: 'play', body: '<div class="hub ow-play"></div>' });
  if (!main) return null;
  const hub = main.querySelector('.ow-play');

  const draw = () => {
    const game = entry.game; // the view at his current stage
    const gp = store.game(game.id);
    const s = game.stage;
    const chipsX = hub.querySelector('.chips')?.scrollLeft || 0;
    const pool = suggestionPool(game, gp);
    if (st.playFocus && !pool.some((it) => it.activity === st.playFocus)) {
      st.playFocus = null;
      st.playShown = VARIETY_SLOTS;
    }
    const ready = s.set && storyReady(game, gp);
    const hints = hintsHTML(game, gp, storyHints(game, gp), hintsOpen);
    const all = suggestions(game, gp, { focus: st.playFocus, max: 0 });
    const shown = all.slice(0, Math.max(VARIETY_SLOTS, st.playShown));
    let html = progressHTML(game, gp) + stageHTML(game);

    // Focus chips: "For you", then each activity that has something to suggest.
    const acts = game.activities.filter((a) => pool.some((it) => it.activity === a.id));
    if (acts.length) {
      html += `<div class="chips ow-chips" role="group" aria-label="Show">${[['', 'For you'], ...acts.map((a) => [a.id, a.title])]
        .map(([k, label]) => {
          const on = (st.playFocus || '') === k;
          return `<button type="button" class="chip${on ? ' is-on' : ''}" data-act="focus" data-k="${esc(k)}" aria-pressed="${on}"><span>${esc(label)}</span></button>`;
        })
        .join('')}</div>`;
    }
    if (ready) html += storyHTML(game, true) + hints;
    if (shown.length) html += `<div class="now-list ow-list">${shown.map((it) => cardHTML(game, it, gp)).join('')}</div>`;
    else if (!s.set) html += `<div class="ow-list">${emptyBox('Nothing to suggest yet')}</div>`;
    else if (!ready) html += `<div class="all-done ow-list">${icons.check}<span>${s.finished ? 'Everything is done' : 'Nothing left to suggest right now'}</span></div>`;
    if (all.length > shown.length) html += `<button type="button" class="more-btn solo ow-more" data-act="more">More ideas</button>`;
    if (!ready) html += storyHTML(game, false) + hints;
    if (s.set) {
      html += `<button type="button" class="row-link solo ow-catchup-btn" data-act="catchup" aria-haspopup="dialog"><span class="row-icon">${icons.listChecks}</span><span class="row-main"><span class="row-title">Tick what you already did</span><span class="row-sub">Things you did before you started using this</span></span><span class="row-chev">${icons.chevron}</span></button>`;
    }
    if (game.activities.length) {
      html += `<button type="button" class="row-link solo ow-likes-btn" data-act="likes" aria-haspopup="dialog"><span class="row-icon">${icons.settings}</span><span class="row-main"><span class="row-title">What I like</span></span><span class="row-chev">${icons.chevron}</span></button>`;
    }
    if (game.lockedItems) html += laterHTML(`${game.lockedItems} more things appear later in the story`);
    hub.innerHTML = html;
    const chips = hub.querySelector('.chips');
    if (chips) chips.scrollLeft = chipsX;
  };
  draw();

  hub.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !hub.contains(el)) return;
    const game = entry.game;
    const act = el.dataset.act;
    if (act === 'stage') return openStageSheet(game);
    if (act === 'scan') return scanSheet(game);
    if (act === 'catchup') return openCatchUp(game, { onDone: draw });
    if (act === 'did-it') return didIt(game);
    if (act === 'likes') return openLikesSheet(game, draw);
    if (act === 'hints') {
      hintsOpen = !hintsOpen;
      draw();
      return;
    }
    if (act === 'more') {
      st.playShown = Math.max(VARIETY_SLOTS, st.playShown) + VARIETY_SLOTS;
      draw();
      return;
    }
    if (act === 'focus') {
      st.playFocus = el.dataset.k || null;
      st.playShown = VARIETY_SLOTS;
      draw();
      const chip = hub.querySelector(`.chip[data-k="${CSS.escape(el.dataset.k)}"]`);
      const box = hub.querySelector('.chips');
      if (chip && box) {
        const r = chip.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        if (r.left < b.left + 16 || r.right > b.right - 16) box.scrollBy({ left: r.left - b.left - b.width / 2 + r.width / 2, behavior: reduced() ? 'auto' : 'smooth' });
      }
      return;
    }
    const card = el.closest('.ow-card');
    // Story pickups aren't in the visible game's lists, only in the whole game.
    const item = card ? game.byId.get(card.dataset.id) || (card.closest('.ow-hint-list') && game.full.byId.get(card.dataset.id)) : null;
    if (!item) return;
    if (act === 'open') openItemSheet(game, item, { onChange: draw, card });
    else if (act === 'done') setDone(game, item, true, { card, redraw: draw });
    else if (act === 'skip') skip(game, item, { card, redraw: draw });
  });
  return null;
}
