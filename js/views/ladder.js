// Picture groups (e.g. a weapon and its camos), see js/ladder.js:
//   - picker tiles: the group's picture, name, n/total and a strip
//   - the group page: the picture on a stage, progress, then a segmented
//     control between "Do now" (what to work on, big Done buttons) and the
//     picture grid of every item. Tapping a picture opens it in a sheet.
//   - ticking an item also ticks everything that must have come before it
//     (Gold ticks the military and special camos), with one Undo for all.
import * as store from '../store.js';
import { esc, relTime } from '../util.js';
import { renderInline } from '../markdown.js';
import { tally, isDone } from '../progress.js';
import { gamePage, groupHref, guideHref, openSheet, closeSheet, toast, md, mdCtx, guideSheet, buzz, pulse, picHTML, laterHTML, goneHTML, bindItems } from '../ui.js';
import { icons } from '../icons.js';
import { gameUI } from '../state.js';
import { videoLinkHTML } from '../clip.js';
import {
  hasBuilds,
  ladderOf,
  readItem,
  placeOf,
  isLocked,
  doNow,
  alsoTicks,
  describeItems,
  prereqTally,
  displayTitle,
  initials,
} from '../ladder.js';

const reducedMotion = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// The fixed-size picture box lives in js/ui.js; kept exported here for the other views.
export { picHTML };

/** One small cell per item, grouped like the picture grid (lit = done). */
export function stripHTML(group, gp, cls = '') {
  const parts = ladderOf(group).parts;
  if (group.items.length > 40) {
    const t = tally(gp, group.items);
    return `<span class="strip strip-bar${cls}" aria-hidden="true"><span style="width:${t.pct}%"></span></span>`;
  }
  return `<span class="strip${cls}" aria-hidden="true">${parts
    .map((p) => `<span class="strip-part" style="flex-grow:${p.items.length}">${p.items.map((it) => `<i${isDone(gp, it) ? ' class="on"' : ''}></i>`).join('')}</span>`)
    .join('')}</span>`;
}

const isComplete = (gp, g) => g.items.length > 0 && g.items.every((it) => isDone(gp, it));

/** A weapon's tier (S to D) in the same badge as the Classes tab's cards. */
export const tierHTML = (tier, { cls = '' } = {}) =>
  tier ? `<span class="tier tier-${tier.toLowerCase()}${cls ? ` ${cls}` : ''}" aria-label="Tier ${tier}">${tier}</span>` : '';

/** Picker tile for a group with a picture (or pictured items). */
export function groupTileHTML(game, g, gp, { showClass = false } = {}) {
  const t = tally(gp, g.items);
  const on = !!gp.starred[g.key];
  const done = isComplete(gp, g);
  const name = displayTitle(g);
  const label = `${name}${g.class ? `, ${g.class}` : ''}${g.tier ? `, ${g.tier} tier` : ''}${g.items.length ? `: ${done ? 'all done' : `${t.done} of ${t.total} done`}` : ''}`;
  // Open world: a group without its own picture shows its first item's (only unlocked items are here).
  const own = g.image || game.layout.type !== 'openworld';
  const art = own ? g.image : g.items.find((it) => it.image)?.image || '';
  return `<div class="wtile${on ? ' is-starred' : ''}${done ? ' is-complete' : ''}" data-key="${esc(g.key)}">
    <a class="wtile-link" href="${groupHref(game, g)}" aria-label="${esc(label)}">
      <span class="wtile-art">${picHTML(art, { cls: own ? 'pic-wide' : 'pic-wide pic-cover', ph: initials(name) })}${tierHTML(g.tier, { cls: 'wtile-tier' })}</span>
      <span class="wtile-name">${esc(name)}</span>
      ${showClass && g.class ? `<span class="wtile-class">${esc(g.class)}</span>` : ''}
      ${g.items.length ? `<span class="wtile-foot">${stripHTML(g, gp)}<span class="wtile-n">${done ? `${icons.check}All` : `${t.done}/${t.total}`}</span></span>` : ''}
    </a>
    <button type="button" class="star-btn wtile-star" data-act="star" aria-pressed="${on}" aria-label="${on ? 'Unstar' : 'Star'} ${esc(name)}">${icons.star}</button>
  </div>`;
}

export { isComplete };

// The group page -----------------------------------------------------------------

const inline = (game, s) => renderInline(s, mdCtx(game));

function tileState(g, it, gp) {
  if (isDone(gp, it)) return { cls: 'is-done', badge: icons.check, label: 'done' };
  if (isLocked(g, it, gp)) return { cls: 'is-locked', badge: icons.lock, label: 'locked' };
  const r = readItem(it);
  const lv = r.level ?? r.opensAt;
  return lv != null ? { cls: 'is-todo', badge: `Lv ${lv}`, label: `not done, level ${lv}` } : { cls: 'is-todo', badge: '', label: 'not done' };
}

function camoTileHTML(g, it, gp) {
  const s = tileState(g, it, gp);
  return `<button type="button" class="ctile ${s.cls}" data-act="camo-open" data-id="${esc(it.id)}" aria-label="${esc(it.title)}: ${s.label}">
    <span class="ctile-box">${picHTML(it.image, { cls: 'pic-sq', ph: initials(it.title) })}<span class="ctile-badge">${s.badge}</span></span>
    <span class="ctile-name">${esc(it.title)}</span>
  </button>`;
}

/** Prerequisite line with progress ("First get Gold on 8 Assault Rifles. 3/8"). */
function prereqHTML(game, g, it, gp, locked, cls) {
  const r = readItem(it);
  if (!r.prereq) return '';
  // Once the item itself is ticked, its prerequisite was met in the game.
  const t = isDone(gp, it) ? null : prereqTally(g, it, gp);
  const met = isDone(gp, it) || (t && t.done >= t.of);
  return `<p class="prq ${cls}${locked ? ' is-locked' : ''}${met ? ' is-met' : ''}">${met ? icons.check : icons.lock}<span>${inline(game, r.prereq)}${
    t ? ` <b class="prq-n">${t.done}/${t.of}</b>` : ''
  }</span></p>`;
}

/** The challenge: level line, or main line big + secondary lines small. */
function challengeHTML(game, it, { sheet = false } = {}) {
  const r = readItem(it);
  let html = '';
  if (r.level != null) html += `<p class="cl-main">${inline(game, r.levelText)}</p>`;
  r.lines.forEach((l, i) => {
    html +=
      i === 0
        ? `<p class="cl-main">${sheet ? `<span class="cl-k">${esc(l.label)}</span>` : ''}${inline(game, l.text)}</p>`
        : `<p class="cl-sub"><span class="cl-k">${esc(l.label)}</span>${inline(game, l.text)}</p>`;
  });
  if (r.rest.length) {
    if (sheet || (!r.lines.length && r.level == null)) html += `<div class="md cl-md">${md(game, sheet ? r.rest.join('\n\n') : r.rest[0])}</div>`;
  }
  if (r.opensAt != null) html += `<p class="cl-note">${icons.lock}<span>Opens at weapon level ${r.opensAt}</span></p>`;
  if (it.tip) html += `<p class="cl-tip">${icons.mapPin}<span>${inline(game, it.tip)}</span></p>`;
  return html;
}

function nowCardHTML(game, g, { item: it, kind, locked }, gp) {
  const pl = placeOf(g, it);
  const where = pl.part ? `${esc(pl.part)} · ${pl.n} of ${pl.of}` : '';
  return `<article class="now is-${kind}${locked ? ' is-locked' : ''}" data-id="${esc(it.id)}">
    <button type="button" class="now-head" data-act="camo-open" data-id="${esc(it.id)}" aria-label="${esc(it.title)}: details">${picHTML(it.image, {
      cls: 'pic-sq now-pic',
      ph: initials(it.title),
    })}<span class="now-titles"><span class="now-name">${esc(it.title)}</span>${where ? `<span class="now-where">${where}</span>` : ''}</span></button>
    <div class="now-main">
      ${kind === 'chain' ? prereqHTML(game, g, it, gp, locked, 'now-prq') : ''}
      <div class="now-cl">${challengeHTML(game, it)}</div>
    </div>
    ${
      locked
        ? `<button type="button" class="now-side now-have" data-act="camo-done" data-id="${esc(it.id)}" aria-label="I already have ${esc(it.title)}">${icons.check}<span>I have it</span></button>`
        : `<button type="button" class="now-side now-done" data-act="camo-done" data-id="${esc(it.id)}" aria-label="Mark ${esc(it.title)} done">${icons.check}<span>Done</span></button>`
    }
  </article>`;
}

// Builds (loadouts): one card per range ------------------------------------------------

const RANGE_LABEL = { short: 'Short', medium: 'Medium', long: 'Long' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10-31" → "31 Oct 2026", "2026-10" → "Oct 2026"; anything else as written. */
export function shortDate(s) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(s || '').trim());
  if (!m || !MONTHS[Number(m[2]) - 1]) return String(s || '').trim();
  return `${m[3] ? `${Number(m[3])} ` : ''}${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** Where the build comes from: a YouTube video plays here (from its &t=), other links open outside. */
function sourceHTML(src) {
  if (!src) return '';
  const label = [src.name, shortDate(src.date)].filter(Boolean).join(' · ');
  const clip = src.url ? videoLinkHTML(src.url, esc(label)) : null;
  if (clip) return `<p class="bld-src">${clip}</p>`;
  if (src.url) {
    return `<p class="bld-src"><a class="bld-ext" href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">${icons.external}<span>${esc(label)}</span></a></p>`;
  }
  return `<p class="bld-src is-text">${esc(label)}</p>`;
}

function buildHTML(game, b) {
  const levels = b.attachments.map((a) => a.level);
  const allLevels = levels.every((n) => n != null);
  const pair = b.pair
    ? b.pair
        .split(/\s+·\s+|\n+/)
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
  return `<article class="bld" data-range="${b.range}" aria-label="${RANGE_LABEL[b.range]} range build">
    <ul class="bld-atts">${b.attachments
      .map(
        (a) => `<li class="bld-att"><span class="bld-att-main"><span class="bld-slot">${esc(a.slot)}</span><span class="bld-name">${esc(a.name)}</span></span>${
          a.level != null ? `<span class="bld-lvl">Lvl ${a.level}</span>` : ''
        }</li>`
      )
      .join('')}</ul>
    ${allLevels ? `<p class="bld-unlock">Everything unlocked at weapon level ${Math.max(...levels)}</p>` : ''}
    ${b.why ? `<p class="bld-why">${inline(game, b.why)}</p>` : ''}
    ${pair.length ? `<div class="bld-pair"><p class="bld-k">Run it with</p>${pair.map((x) => `<p class="bld-pair-l">${inline(game, x)}</p>`).join('')}</div>` : ''}
    ${sourceHTML(b.source)}
    ${b.derived ? `<p class="bld-derived">Adapted from the nearest published build</p>` : ''}
  </article>`;
}

/**
 * The page of one picture group. opts: root (the group is a tab of its
 * own), single (the game's only group: no star), sharedGuide (the guide
 * every item points at, shown once at the bottom).
 */
export function renderLadderGroup(ctx, entry, g, { root = false, single = false, sharedGuide = null, openItem = null } = {}) {
  const { game } = entry;
  const L = ladderOf(g);
  const st = gameUI(game.id);
  const name = displayTitle(g);
  const allLabel = game.layout.type === 'loadouts' && game.layout.checklist !== 'Checklist' ? `All ${game.layout.checklist.toLowerCase()}` : 'Everything';
  const meta = [g.class, g.note].filter(Boolean).map(esc).join(' · ');
  // Segments: Builds (a weapon with builds or a note), Do now (a ladder), the grid (any items).
  const builds = g.builds || [];
  const segs = [
    ...(hasBuilds(g) ? [['builds', 'Builds']] : []),
    ...(g.items.length && L.isLadder ? [['now', 'Do now']] : []),
    ...(g.items.length ? [['all', allLabel]] : []),
  ];
  const can = (v) => segs.some(([k]) => k === v);
  let view = can(st.ladderView) ? st.ladderView : segs[0]?.[0] || 'all';
  const ranges = builds.map((b) => b.range);
  let range = ranges.includes(st.buildRange) ? st.buildRange : ranges[0];
  const notesGuide = game.guideById.get('builds-notes');
  const rangesHTML = () =>
    ranges.length > 1
      ? `<div class="chips bld-ranges" role="group" aria-label="Range">${ranges
          .map((r) => `<button type="button" class="chip${r === range ? ' is-on' : ''}" data-act="range" data-r="${r}" aria-pressed="${r === range}">${RANGE_LABEL[r]} range</button>`)
          .join('')}</div>`
      : ranges.length
        ? `<p class="bld-one">${RANGE_LABEL[ranges[0]]} range</p>`
        : '';
  const buildsPaneHTML = () =>
    builds.length
      ? `${rangesHTML()}<div class="bld-body">${buildHTML(game, builds.find((b) => b.range === range))}</div>${
          game.builds?.asOf
            ? `<p class="bld-asof">Builds as of ${esc(game.builds.asOf)}${
                notesGuide ? ` · <a href="${guideHref(game, notesGuide)}">${esc(notesGuide.title)}</a>` : ''
              }</p>`
            : ''
        }`
      : `<div class="bld-note md">${md(game, g.buildsNote)}</div>`;

  const starHTML = (gp) => {
    if (single) return '';
    const on = !!gp.starred[g.key];
    return `<button type="button" class="round-btn star-toggle${on ? ' is-on' : ''}" data-act="star" aria-pressed="${on}" aria-label="${
      on ? 'Starred: tap to unstar' : 'Star this one so it stays on top'
    }">${icons.star}</button>`;
  };
  const progressHTML = (gp) => {
    const t = tally(gp, g.items);
    return `<span class="lad-n"><b>${t.done}</b> of ${t.total}${isComplete(gp, g) ? ' · all done' : ''}</span>${stripHTML(g, gp, ' strip-lg')}`;
  };
  // Open world: one untagged section needs no "Other" heading.
  const bare = g.plain && L.parts.length === 1 && !L.parts[0].items[0]?.tags[0];
  const gridHTML = (gp) =>
    L.parts
      .map((p) => {
        const t = tally(gp, p.items);
        return `<div class="cg">${bare ? '' : `<div class="sec-h"><h2>${esc(p.title)}</h2><span class="sec-n cg-n">${t.done}/${t.total}</span></div>`}
          <div class="cg-grid${p.items.length <= 3 ? ' is-few' : ''}">${p.items.map((it) => camoTileHTML(g, it, gp)).join('')}</div></div>`;
      })
      .join('');

  const helpGuide = g.help ? game.guideById.get(g.help) : null;
  const gp0 = store.game(game.id);
  const main = gamePage(ctx, entry, {
    root,
    tab: 'checklist',
    title: name,
    cls: 'page-ladder',
    body: `<section class="lad-head">
        ${g.image ? `<div class="lad-stage">${picHTML(g.image, { cls: 'pic-wide lad-icon', ph: initials(name), alt: name })}</div>` : ''}
        <div class="lad-title-row">
          <div class="lad-titles"><h1 class="lad-name"${root ? '' : ' data-title-anchor'}>${esc(name)}</h1>${meta ? `<p class="lad-meta">${meta}</p>` : ''}</div>
          <span class="lad-star">${starHTML(gp0)}</span>
        </div>
        ${g.tier || g.role ? `<p class="lad-role">${tierHTML(g.tier)}${g.role ? `<span>${esc(g.role)}</span>` : ''}</p>` : ''}
        ${g.items.length ? `<div class="lad-progress">${progressHTML(gp0)}</div>` : ''}
        ${
          helpGuide
            ? `<button type="button" class="lad-help" data-act="help" aria-haspopup="dialog">${icons.bolt}<span>${esc(helpGuide.title)}</span>${icons.chevron}</button>`
            : ''
        }
      </section>
      ${
        segs.length > 1
          ? `<div class="lad-seg"><div class="seg seg-${segs.length}${can('builds') ? ' has-builds' : ''}" role="tablist" aria-label="Show" data-v="${view}">${segs
              .map(
                ([k, label]) =>
                  `<button type="button" role="tab" data-act="view" data-v="${k}" aria-selected="${view === k}">${esc(label)}${
                    k === 'builds' ? '' : `<span class="seg-n ${k}-n"></span>`
                  }</button>`
              )
              .join('')}</div></div>`
          : ''
      }
      ${can('builds') ? `<section class="lad-pane pane-builds" data-v="builds"${view === 'builds' ? '' : ' hidden'} aria-label="Builds">${buildsPaneHTML()}</section>` : ''}
      ${can('now') ? `<section class="lad-pane pane-now" data-v="now"${view === 'now' ? '' : ' hidden'}><div class="now-list"></div></section>` : ''}
      ${can('all') ? `<section class="lad-pane pane-all" data-v="all"${view === 'all' ? '' : ' hidden'} aria-label="${esc(allLabel)}">${gridHTML(gp0)}</section>` : ''}
      ${
        sharedGuide
          ? `<div class="block lad-guide"><a class="row-link solo" href="${guideHref(game, sharedGuide)}"><span class="row-icon">${icons.book}</span><span class="row-main"><span class="row-title">${esc(
              sharedGuide.title
            )}</span></span><span class="row-chev">${icons.chevron}</span></a></div>`
          : ''
      }${goneHTML(game, g)}${g.locked ? laterHTML(`${g.locked} more later in the story`) : ''}`,
  });
  if (!main) return null;
  const goneEl = main.querySelector('.ow-gone');
  if (goneEl) bindItems(goneEl);
  const progressEl = main.querySelector('.lad-progress');
  const nowList = main.querySelector('.now-list');
  const segEl = main.querySelector('.lad-seg');

  const counts = () => {
    if (!segEl) return;
    const gp = store.game(game.id);
    const t = tally(gp, g.items);
    const left = t.total - t.done;
    const nowN = main.querySelector('.now-n');
    const allN = main.querySelector('.all-n');
    if (nowN) nowN.textContent = left ? String(doNow(g, gp).length) : '';
    if (allN) allN.textContent = `${t.done}/${t.total}`;
  };

  const drawNow = () => {
    if (!nowList) return;
    const gp = store.game(game.id);
    const list = doNow(g, gp);
    nowList.innerHTML = list.length
      ? list.map((e) => nowCardHTML(game, g, e, gp)).join('')
      : `<div class="all-done">${icons.check}<span>All ${g.items.length} done</span></div>`;
  };
  drawNow();
  counts();

  const setView = (v) => {
    view = v;
    st.ladderView = v;
    main.querySelectorAll('[data-act="view"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.v === v)));
    segEl.querySelector('.seg').dataset.v = v;
    main.querySelectorAll('.lad-pane[data-v]').forEach((p) => (p.hidden = p.dataset.v !== v));
    // Keep the control where it is; just bring the top of the list under it.
    const segTop = segEl.getBoundingClientRect().top;
    const stuck = parseFloat(getComputedStyle(segEl).top) || 0;
    if (segTop <= stuck + 1) window.scrollTo(0, window.scrollY + segTop - stuck);
  };

  const update = (card = null, ticked = []) => {
    const gp = store.game(game.id);
    if (progressEl) progressEl.innerHTML = progressHTML(gp);
    main.querySelectorAll('.ctile').forEach((tile) => {
      const it = game.byId.get(tile.dataset.id);
      if (!it) return;
      const s = tileState(g, it, gp);
      tile.className = `ctile ${s.cls}`;
      tile.querySelector('.ctile-badge').innerHTML = s.badge;
      tile.setAttribute('aria-label', `${it.title}: ${s.label}`);
      if (ticked.includes(it)) pulse(tile.querySelector('.ctile-box'));
    });
    main.querySelectorAll('.cg').forEach((cg, i) => {
      const t = tally(gp, L.parts[i]?.items || []);
      const n = cg.querySelector('.cg-n');
      if (n) n.textContent = `${t.done}/${t.total}`;
    });
    counts();
    if (card && card.isConnected && !reducedMotion()) {
      card.classList.add('leaving');
      setTimeout(drawNow, 200);
    } else drawNow();
  };

  const setDone = (item, on, card = null) => {
    const gp = store.game(game.id);
    // Ticking also ticks what must have come before; unticking is one item.
    const extra = on ? alsoTicks(g, item, gp) : [];
    const touched = [item, ...extra];
    const snap = store.snapshotItems(game.id, touched.map((it) => it.id));
    if (on) store.markDone(game.id, touched);
    else if (item.type === 'counter') store.setCount(game.id, item.id, 0, item.target);
    else store.setChecked(game.id, item.id, false);
    if (on) buzz();
    update(card, on ? touched : []);
    const msg = on ? (extra.length ? `${item.title} done. Also ticked ${describeItems(g, extra)}` : `${item.title} done`) : `${item.title}: not done`;
    toast(msg, {
      action: 'Undo',
      ms: 8000,
      onAction: () => {
        store.restoreItems(game.id, snap);
        update();
      },
    });
  };

  const openItemSheet = (item) => {
    const gp = store.game(game.id);
    const done = isDone(gp, item);
    const locked = !done && isLocked(g, item, gp);
    const pl = placeOf(g, item);
    const at = gp.checked[item.id];
    const state = done ? `Done${at > 1 ? ` ${relTime(at)}` : ''}` : locked ? 'Locked' : 'Not done yet';
    const lower = done ? [] : alsoTicks(g, item, gp);
    const guide = item.guide ? game.guideById.get(item.guide) : null;
    const action = done
      ? `<button type="button" class="btn big csheet-btn" data-act="sheet-undo">${icons.undo}<span>Mark as not done</span></button>`
      : locked
        ? `<button type="button" class="btn primary big csheet-btn" data-act="sheet-done">${icons.check}<span>I already have this</span></button>`
        : `<button type="button" class="btn primary big csheet-btn" data-act="sheet-done">${icons.check}<span>Done</span></button>`;
    const body = openSheet({
      title: item.title,
      html: `<div class="csheet${done ? ' is-done' : ''}${locked ? ' is-locked' : ''}">
        <div class="csheet-top">
          <div class="csheet-pic">${picHTML(item.image, { cls: 'pic-sq', ph: initials(item.title), alt: item.title })}</div>
          <div class="csheet-facts">
            ${pl.part ? `<span class="csheet-place">${esc(pl.part)} · ${pl.n} of ${pl.of}</span>` : ''}
            <span class="csheet-st">${done ? icons.check : locked ? icons.lock : ''}${esc(state)}</span>
          </div>
        </div>
        ${prereqHTML(game, g, item, gp, locked, 'csheet-prq')}
        <div class="csheet-cl">${challengeHTML(game, item, { sheet: true })}</div>
        <div class="csheet-actions">${action}</div>
        ${lower.length ? `<p class="csheet-hint">Also ticks ${esc(describeItems(g, lower))}, since you can't have ${esc(item.title)} without them</p>` : ''}
        ${guide ? `<a class="text-btn csheet-guide" href="${guideHref(game, guide)}">${icons.book}<span>${esc(guide.title)}</span></a>` : ''}
      </div>`,
    });
    body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="sheet-done"], [data-act="sheet-undo"]');
      if (!b) return;
      closeSheet({ animate: true });
      setDone(item, b.dataset.act === 'sheet-done');
    });
  };

  main.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !main.contains(el)) return;
    const act = el.dataset.act;
    if (act === 'star') {
      store.setStarred(game.id, g.key, !store.game(game.id).starred[g.key]);
      main.querySelector('.lad-star').innerHTML = starHTML(store.game(game.id));
      return;
    }
    if (act === 'view') {
      if (el.dataset.v !== view) setView(el.dataset.v);
      return;
    }
    if (act === 'range') {
      if (el.dataset.r === range) return;
      range = el.dataset.r;
      st.buildRange = range;
      main.querySelectorAll('[data-act="range"]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.r === range));
        b.classList.toggle('is-on', b.dataset.r === range);
      });
      main.querySelector('.bld-body').innerHTML = buildHTML(game, builds.find((b) => b.range === range));
      return;
    }
    if (act === 'help' && helpGuide) {
      guideSheet(game, helpGuide, {
        lead: g.tip ? `<div class="hsheet-own"><p class="hsheet-k">${esc(name)}</p><div class="md">${md(game, g.tip)}</div></div>` : '',
      });
      return;
    }
    const item = el.dataset.id ? game.byId.get(el.dataset.id) : null;
    if (!item || item.group !== g) return;
    if (act === 'camo-open') {
      if (openItem) openItem(item, { onChange: () => update() });
      else openItemSheet(item);
    }
    else if (act === 'camo-done') setDone(item, true, el.closest('.now'));
  });
  return null;
}

