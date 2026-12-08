// Set up from pictures (open-world games whose file has "story.scan"). He
// photographs his TV (the pause menu with his story %, the map, the progress
// pages) or picks screenshots; the pictures are shrunk here and read by the
// edge function game-tracker-read (supabase/functions/game-tracker-read),
// which returns only what is on them:
//   { percent, missionTitles, chapter, done: [names], counts: [{ label, done, total }], unreadable }
// Matching happens here, against the game file, so the server never needs
// the story: mission names by hash (the file holds no names), "done" names
// against the items he can see at that stage (never a gated one). Nothing is
// saved until he confirms, and the only mission name ever shown is the one
// read from his own screen that matched.
import * as store from './store.js';
import { API, KEY } from './sync.js';
import { esc, fold, plural } from './util.js';
import { missionPosition, visibleGame, isSettled, isDone, countValue, newlyUnlocked } from './progress.js';
import { openSheet, closeSheet, toast, buzz } from './ui.js';
import { icons } from './icons.js';
import { rerender } from './router.js';

export const READ_URL = `${API}/functions/v1/game-tracker-read`;
export const MAX_PICTURES = 6;
const LONG_SIDE = 1568;
const QUALITY = 0.8;
const TIMEOUT_MS = 150_000;

/** The game reads pictures (open world, "story.scan" in its file). */
export function canScan(game) {
  const full = game?.full || game;
  return full?.layout?.type === 'openworld' && !!full.story?.scan;
}

const fmtPct = (p) => String(Math.round((Number(p) || 0) * 10) / 10);

// Pictures ---------------------------------------------------------------------------

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => reject(r.error || new Error('read'));
    r.readAsDataURL(blob);
  });
}

/**
 * A picture file → { data (base64 JPEG), url (for a thumbnail), width, height }:
 * longest side at most 1568 px, JPEG at 0.8. The browser turns phone photos
 * the right way up when it draws them. Throws when it can't open the file.
 */
export async function shrink(file) {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) throw new Error('empty picture');
    const k = Math.min(1, LONG_SIDE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * k));
    canvas.height = Math.max(1, Math.round(h * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/jpeg', QUALITY));
    return { data: await blobToBase64(blob), url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(src);
  }
}

// Reading ---------------------------------------------------------------------------

export class ReadError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const MSG = {
  offline: "You're offline. Connect to the internet to read your pictures, or type it in.",
  unreachable: "Couldn't reach the server. Try again, or type it in.",
  slow: 'Reading took too long. Try again with fewer pictures, or type it in.',
  limit: "You've read enough pictures for today. Type it in instead, or try again tomorrow.",
  big: 'These pictures are too big. Try fewer at a time.',
  bad: "These pictures couldn't be read. Try other ones.",
  off: "Reading pictures isn't available right now. Type it in instead.",
  failed: "Couldn't read the pictures right now. Try again, or type it in.",
};

/** The function's answer, checked: anything missing or of the wrong type becomes empty. */
export function cleanRead(body) {
  const o = body && typeof body === 'object' ? body : {};
  const texts = (v, max) =>
    (Array.isArray(v) ? v : [])
      .filter((x) => typeof x === 'string')
      .map((x) => x.replace(/\s+/g, ' ').trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, max);
  const whole = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  return {
    percent: typeof o.percent === 'number' && Number.isFinite(o.percent) && o.percent >= 0 && o.percent <= 100 ? o.percent : null,
    missionTitles: texts(o.missionTitles, 8),
    chapter: typeof o.chapter === 'string' && o.chapter.trim() ? o.chapter.trim().slice(0, 80) : null,
    done: texts(o.done, 150),
    counts: (Array.isArray(o.counts) ? o.counts : [])
      .filter((c) => c && typeof c.label === 'string' && c.label.trim() && whole(c.done) != null)
      .map((c) => ({ label: c.label.trim().slice(0, 120), done: c.done, total: whole(c.total) }))
      .slice(0, 40),
    unreadable: o.unreadable === true,
  };
}

/** Send the pictures to be read. → cleanRead(answer); throws a ReadError with a sentence to show. */
export async function readPictures(pics, { game = '', signal = null } = {}) {
  if (navigator.onLine === false) throw new ReadError('offline', MSG.offline);
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  let res;
  try {
    res = await fetch(READ_URL, {
      method: 'POST',
      cache: 'no-store',
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ images: pics.map((p) => ({ media_type: 'image/jpeg', data: p.data })), game: String(game || '').slice(0, 80) }),
      signal: ctrl.signal,
    });
  } catch {
    if (signal?.aborted) throw new ReadError('cancelled', '');
    if (timedOut) throw new ReadError('slow', MSG.slow);
    throw new ReadError('offline', navigator.onLine === false ? MSG.offline : MSG.unreachable);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (res.ok) return cleanRead(body);
  const said = typeof body?.message === 'string' && body.message.trim() ? body.message.trim().slice(0, 200) : '';
  if (res.status === 429) throw new ReadError('limit', said || MSG.limit);
  if (res.status === 413) throw new ReadError('big', said || MSG.big);
  if (res.status === 400) throw new ReadError('bad', said || MSG.bad);
  if (res.status === 403 || res.status === 404 || res.status === 401 || body?.error === 'not_configured') throw new ReadError('off', MSG.off);
  throw new ReadError('failed', said || MSG.failed);
}

// Matching ----------------------------------------------------------------------------

/** "Mission: The Long Night", "The Long Night - 43%"... → the bits that could be the name itself. */
const LABEL = /^(?:(?:last|current|next|active|latest)\s+)?(?:story\s+)?(?:mission|quest|job|objective|chapter|save)\s*[:\-–—]\s*/i;
function variants(text) {
  const out = [];
  const add = (s) => {
    const t = String(s || '')
      .replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s.]+$/g, '')
      .trim();
    if (t && !out.includes(t)) out.push(t);
  };
  const noPct = text.replace(/\s*[-–—|·•(]?\s*\d{1,3}(?:[.,]\d+)?\s*%.*$/, '');
  for (const s of [text, noPct]) {
    add(s);
    add(s.replace(LABEL, ''));
  }
  for (const part of noPct.split(/\s+[-–—]\s+|\s*[|·•]\s*|:\s+/)) {
    add(part);
    add(part.replace(LABEL, ''));
  }
  return out;
}

/**
 * The story mission named on his screen → { pos, text } or null. Each
 * candidate is looked up by hash only. Several matches (a save slot and a
 * current objective): the one whose story % is closest to the % read.
 */
export function matchMission(full, titles, percent = null) {
  const found = [];
  titles.forEach((t, order) => {
    for (const v of variants(t)) {
      const pos = missionPosition(full, v);
      if (pos) {
        found.push({ pos, text: v, order });
        break;
      }
    }
  });
  if (!found.length) return null;
  const ms = full.story?.missions || [];
  if (percent != null && ms.length) {
    const d = (f) => Math.abs((ms[f.pos - 1]?.pct ?? 0) - percent);
    found.sort((a, b) => d(a) - d(b) || a.order - b.order);
  }
  return { pos: found[0].pos, text: found[0].text };
}

/** "Postcard: Sunset Pier!" → "postcard sunset pier". */
export const normName = (s) =>
  fold(s)
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Same thing? Equal once cleaned up, or one contains the other as whole
 * words when the shorter has 8+ letters and is at least half the longer.
 */
export function sameName(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.replace(/ /g, '').length < 8 || short.length / long.length < 0.5) return false;
  return ` ${long} `.includes(` ${short} `);
}

/**
 * Items named on his screens as done, among those he can see at that stage
 * (view: visibleGame at that stage) and hasn't done yet. A name that fits
 * more than 3 items is too vague and is left out. File order.
 */
export function matchDone(view, gp, names) {
  const pool = [...view.byId.values()].filter((it) => !it.inStory && !isSettled(view, gp, it)).map((it) => [it, normName(it.title)]);
  const hits = new Map();
  for (const name of names) {
    const n = normName(name);
    const m = pool.filter(([, t]) => sameName(n, t));
    if (!m.length || m.length > 3) continue;
    for (const [it] of m) hits.set(it.id, it);
  }
  return [...hits.values()].sort((a, b) => a.order - b.order);
}

/** Progress counters on his screens ("Meditation spots 3/10") → [{ item, value }] for counter items he can see. */
export function matchCounts(view, gp, counts) {
  const pool = [...view.byId.values()].filter((it) => it.type === 'counter' && !it.inStory && !isDone(gp, it));
  const out = [];
  for (const c of counts) {
    const n = normName(c.label);
    const m = pool.filter((it) => sameName(n, normName(it.title)));
    if (m.length !== 1 || out.some((o) => o.item.id === m[0].id)) continue;
    const value = Math.min(c.done, m[0].target);
    if (value > countValue(gp, m[0])) out.push({ item: m[0], value });
  }
  return out;
}

/**
 * What the pictures say, against the game → { mission, stage, done, counts, empty }.
 * stage: { n, pct, typed } from the mission that matched (and the % read),
 * or the % alone; null when neither. done/counts: matched at that stage (or
 * his current one when the pictures give none).
 */
export function interpret(full, gp, read, now = Date.now()) {
  const ms = full.story?.missions || [];
  const mission = matchMission(full, read.missionTitles, read.percent);
  let stage = null;
  if (mission) stage = { n: mission.pos, pct: read.percent ?? ms[mission.pos - 1].pct, typed: mission.text };
  else if (read.percent != null) stage = { n: null, pct: read.percent, typed: '' };
  const view = visibleGame(full, { ...gp, stage: stage ? { ...stage, at: now } : gp.stage });
  const done = matchDone(view, gp, read.done);
  const counts = matchCounts(view, gp, read.counts).filter((c) => !done.some((d) => d.id === c.item.id));
  return { mission, stage, done, counts, empty: !stage && !done.length && !counts.length };
}

// The sheet ----------------------------------------------------------------------------

const thumbsHTML = (pics, { remove = false, cls = '' } = {}) =>
  pics.length
    ? `<div class="scan-thumbs${cls ? ` ${cls}` : ''}">${pics
        .map(
          (p, i) => `<div class="scan-thumb"><img src="${esc(p.url)}" alt="Picture ${i + 1}">${
            remove ? `<button type="button" class="scan-thumb-x" data-act="scan-remove" data-i="${i}" aria-label="Remove picture ${i + 1}">${icons.close}</button>` : ''
          }</div>`
        )
        .join('')}</div>`
    : '';

const rowHTML = (id, title, sub) => `<label class="scan-row"><input type="checkbox" class="sr-only" data-id="${esc(id)}" checked><span class="box" aria-hidden="true">${icons.check}</span><span class="scan-row-main"><span class="scan-row-title">${esc(
  title
)}</span>${sub ? `<span class="scan-row-sub">${esc(sub)}</span>` : ''}</span></label>`;

/**
 * "Take a picture of your screen": pick 1 to 6 pictures, read them, show what
 * was read, save only when he says so. onManual: open the typed stage sheet
 * instead; onSaved({ first }): after saving (first = no stage before).
 */
export function openScanSheet(game, { onManual = () => {}, onSaved = () => {} } = {}) {
  const full = game.full || game;
  const id = full.id || game.id;
  const help = full.story?.scan?.help || [];
  let pics = [];
  let mode = 'pick'; // pick | preparing | reading | result | problem
  let error = '';
  let problem = null; // { message, retry }
  let found = null; // interpret() result
  let readCtrl = null;
  let closed = false;

  const body = openSheet({
    title: 'Take a picture of your screen',
    cls: 'sheet-scan',
    html: '<div class="scan"></div>',
    onClose: () => {
      closed = true;
      readCtrl?.abort();
      for (const p of pics) URL.revokeObjectURL(p.url);
    },
  });
  const box = body.querySelector('.scan');

  const pickHTML = () => {
    const room = MAX_PICTURES - pics.length;
    return `${help.length ? `<ul class="scan-help">${help.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
      <p class="scan-lead">A photo of the TV is fine, or a screenshot. Up to ${MAX_PICTURES} pictures.</p>
      ${thumbsHTML(pics, { remove: true })}
      ${mode === 'preparing' ? '<p class="scan-status" role="status"><span class="scan-spin" aria-hidden="true"></span>Getting the pictures ready…</p>' : ''}
      ${
        room > 0 && mode !== 'preparing'
          ? `<label class="btn big scan-pick${pics.length ? '' : ' primary'}">${icons.camera}<span>${pics.length ? 'Add another picture' : 'Take or choose pictures'}</span><input type="file" class="sr-only scan-file" accept="image/*" multiple></label>`
          : ''
      }
      ${pics.length && mode !== 'preparing' ? `<button type="button" class="btn primary big scan-go" data-act="scan-read">Read ${plural(pics.length, 'picture')}</button>` : ''}
      <p class="ow-error scan-error" role="alert"${error ? '' : ' hidden'}>${esc(error)}</p>
      <button type="button" class="text-btn scan-manual" data-act="scan-manual">Type it in instead</button>`;
  };

  const readingHTML = () => `${thumbsHTML(pics, { cls: 'is-dim' })}
    <p class="scan-status" role="status"><span class="scan-spin" aria-hidden="true"></span>Reading your pictures…</p>
    <p class="ow-help scan-wait">This can take up to a minute.</p>
    <button type="button" class="btn big scan-cancel" data-act="scan-cancel">Cancel</button>`;

  const problemHTML = () => `${thumbsHTML(pics, { cls: 'is-small' })}
    <p class="scan-msg" role="alert">${esc(problem.message)}</p>
    ${problem.tips ? `<ul class="scan-help">${problem.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${problem.retry ? '<button type="button" class="btn primary big" data-act="scan-read">Try again</button>' : ''}
    <button type="button" class="btn big${problem.retry ? '' : ' primary'}" data-act="scan-again">Try other pictures</button>
    <button type="button" class="text-btn scan-manual" data-act="scan-manual">Type it in instead</button>`;

  const resultHTML = () => {
    const f = found;
    const pct = f.stage ? fmtPct(f.stage.pct) : '';
    const rows = [
      ...f.done.map((it) => rowHTML(it.id, it.title, it.group?.title || '')),
      ...f.counts.map((c) => rowHTML(c.item.id, c.item.title, `${c.value} of ${c.item.target}`)),
    ];
    let missionPart = '';
    if (f.mission) {
      missionPart = `<p class="field-label">Last story mission you finished</p>
        <p class="scan-mission">“${esc(f.mission.text)}”</p>
        <label class="scan-opt"><input type="checkbox" class="sr-only scan-unfinished"><span class="box" aria-hidden="true">${icons.check}</span><span>I'm still playing this one</span></label>`;
    } else if (f.read.missionTitles.length && f.stage) {
      missionPart = '<p class="ow-help">No story mission name found on your pictures, so this goes by your story %.</p>';
    }
    return `<form class="scan-form" novalidate>
      ${thumbsHTML(pics, { cls: 'is-small' })}
      <label class="field-label" for="scan-pct">Story %</label>
      <div class="ow-pct"><input id="scan-pct" class="ow-input" type="text" inputmode="decimal" autocomplete="off" value="${esc(pct)}" placeholder="Not on your pictures"><span class="ow-pct-sign" aria-hidden="true">%</span></div>
      ${f.stage ? '' : '<p class="ow-help">Your story % wasn\'t on these pictures. Type it here, or try a picture of the pause menu.</p>'}
      ${missionPart}
      ${
        rows.length
          ? `<h3 class="scan-h">Looks already done <span class="scan-n">${rows.length}</span></h3>
             <p class="ow-help scan-h-sub">Untick anything you haven't done.</p>
             <div class="scan-list">${rows.join('')}</div>`
          : ''
      }
      <p class="ow-error" role="alert" hidden></p>
      <button type="submit" class="btn primary big ow-save scan-save">Save</button>
      <div class="scan-alt"><button type="button" class="text-btn" data-act="scan-again">Try other pictures</button><button type="button" class="text-btn" data-act="scan-manual">Type it in instead</button></div>
    </form>`;
  };

  const paint = () => {
    if (closed) return;
    box.className = `scan is-${mode}`;
    box.innerHTML = mode === 'reading' ? readingHTML() : mode === 'result' ? resultHTML() : mode === 'problem' ? problemHTML() : pickHTML();
  };

  const addFiles = async (files) => {
    const list = [...files].filter((f) => !f.type || f.type.startsWith('image/'));
    if (!list.length) return;
    const room = MAX_PICTURES - pics.length;
    error = list.length > room ? `Up to ${MAX_PICTURES} pictures at a time: the first ${plural(room, 'one')} ${room === 1 ? 'was' : 'were'} kept.` : '';
    mode = 'preparing';
    paint();
    let broken = 0;
    for (const f of list.slice(0, room)) {
      try {
        const p = await shrink(f);
        if (closed) return URL.revokeObjectURL(p.url);
        pics.push(p);
      } catch {
        broken++;
      }
    }
    if (broken) error = broken === 1 ? "One picture couldn't be opened. Try a screenshot or another photo." : `${broken} pictures couldn't be opened. Try screenshots or other photos.`;
    mode = 'pick';
    paint();
  };

  const read = async () => {
    if (!pics.length) return;
    mode = 'reading';
    error = '';
    paint();
    readCtrl = new AbortController();
    try {
      const r = await readPictures(pics, { game: full.title || '', signal: readCtrl.signal });
      if (closed) return;
      const gp = store.game(id);
      const f = interpret(full, gp, r);
      f.read = r;
      if (r.unreadable || f.empty) {
        problem = {
          message: r.unreadable ? "Couldn't read a game screen on these pictures." : "Couldn't find your story % or a story mission on these pictures.",
          tips: ['Pause the game first, then get close enough that the text fills the picture.', 'Tilt the phone a little to keep the glare off the text.', 'A screenshot works best, if you can take one.'],
          retry: false,
        };
        mode = 'problem';
      } else {
        found = f;
        mode = 'result';
      }
    } catch (err) {
      if (closed || err.kind === 'cancelled') return;
      problem = { message: err.message || MSG.failed, retry: !['limit', 'off', 'big', 'bad'].includes(err.kind) };
      mode = 'problem';
    } finally {
      readCtrl = null;
    }
    paint();
  };

  const save = (form) => {
    const err = form.querySelector('.ow-error');
    const fail = (msg) => {
      err.textContent = msg;
      err.hidden = false;
    };
    const raw = form.querySelector('#scan-pct').value.trim().replace(',', '.').replace(/\s*%$/, '');
    let pct = null;
    if (raw) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) return fail('Story % is a number from 0 to 100.');
      pct = n;
    }
    const ms = full.story?.missions || [];
    const now = Date.now();
    const m = found.mission;
    let stage = null;
    if (m) {
      const unfinished = !!form.querySelector('.scan-unfinished')?.checked;
      const n = unfinished ? m.pos - 1 : m.pos;
      stage = { n, pct: pct ?? (n > 0 ? ms[n - 1].pct : 0), typed: unfinished ? '' : m.text, at: now };
    } else if (pct != null) stage = { n: null, pct, typed: '', at: now };
    const ticked = new Set([...form.querySelectorAll('.scan-list input:checked')].map((x) => x.dataset.id));
    const items = found.done.filter((it) => ticked.has(it.id));
    const counts = found.counts.filter((c) => ticked.has(c.item.id));
    if (!stage && !items.length && !counts.length) return fail('Nothing to save yet. Add your story %, or type it in instead.');
    const prev = store.game(id).stage ? { ...store.game(id).stage } : null;
    const snap = store.snapshotItems(id, [...items.map((it) => it.id), ...counts.map((c) => c.item.id)]);
    if (stage) store.setStage(id, stage);
    // Done before he set his place: they don't count as done this session.
    if (items.length) store.markDone(id, items, { at: (stage?.at || prev?.at || now) - 1 });
    for (const c of counts) store.setCount(id, c.item.id, c.value, c.item.target);
    buzz();
    closeSheet({ animate: true });
    rerender();
    const gained = stage ? newlyUnlocked(full, prev, stage) : 0;
    const parts = [];
    if (stage) parts.push(`story ${fmtPct(stage.pct)}%`);
    if (items.length || counts.length) parts.push(`${plural(items.length + counts.length, 'thing')} marked done`);
    else if (gained) parts.push(`${plural(gained, 'new thing')} to do`);
    toast(`Saved: ${parts.join(', ')}`, {
      action: 'Undo',
      onAction: () => {
        if (stage) store.setStage(id, prev);
        store.restoreItems(id, snap);
        rerender();
      },
    });
    onSaved({ first: !prev && !!stage });
  };

  box.addEventListener('change', (e) => {
    const input = e.target.closest('.scan-file');
    if (!input) return;
    const files = input.files ? [...input.files] : [];
    input.value = '';
    addFiles(files);
  });
  box.addEventListener('submit', (e) => {
    e.preventDefault();
    save(e.target);
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act^="scan-"]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'scan-read') read();
    else if (act === 'scan-cancel') {
      readCtrl?.abort();
      mode = 'pick';
      paint();
    } else if (act === 'scan-remove') {
      const [p] = pics.splice(Number(b.dataset.i) || 0, 1);
      if (p) URL.revokeObjectURL(p.url);
      error = '';
      paint();
    } else if (act === 'scan-again') {
      for (const p of pics) URL.revokeObjectURL(p.url);
      pics = [];
      found = null;
      problem = null;
      error = '';
      mode = 'pick';
      paint();
    } else if (act === 'scan-manual') {
      closeSheet();
      onManual();
    }
  });
  paint();
}
