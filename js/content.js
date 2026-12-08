// Content model: turns the raw JSON files in games/ into a safe, indexed
// structure. Bad or missing fields are fixed up or skipped (with a message)
// instead of crashing the app. Pure module (no DOM): tools/validate.mjs
// uses it in Node to check the files.
import { DEFAULT_ACCENT, fold, parseYouTube } from './util.js';

/** How the game page is laid out (top-level "layout" in a game file). "openworld" is never guessed. */
export const LAYOUTS = ['story', 'maps', 'loadouts', 'openworld'];
const LAYOUT_KEYS = ['type', 'order', 'cards', 'checklist', 'picker'];

export const STATUS_ORDER = ['playing', 'paused', 'not-started', 'done'];
export const STATUS_LABEL = {
  playing: 'Playing',
  paused: 'Paused',
  'not-started': 'Not started',
  done: 'Done',
};

export function normStatus(value) {
  const k = String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (k === 'notstarted') return 'not-started';
  return STATUS_ORDER.includes(k) ? k : null;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const SAFE_GAME_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
/** Markdown text: a string, or an array of lines (joined with newlines). */
const text = (v) =>
  typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('\n') : '';
const isWebUrl = (v) => /^https?:\/\//i.test(v);

/**
 * A picture: a path relative to games/ ("img/my-game/pic.png") or an
 * https:// link. http:// and other schemes are dropped with a warning.
 */
export function imageRef(value, at, warnings) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') {
    warnings.push(`${at}: "image" should be text (a path or an https:// link); ignored.`);
    return '';
  }
  const s = value.trim();
  if (!s || /^https:\/\//i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//')) {
    warnings.push(`${at}: picture "${s}" must be a path relative to games/ or an https:// link; ignored.`);
    return '';
  }
  return s;
}

/** Optional one-line text field: a string (or number); anything else is ignored with a warning. */
function lineField(value, name, at, warnings) {
  if (value == null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') {
    warnings.push(`${at}: "${name}" should be a short text; ignored.`);
    return '';
  }
  return str(value);
}

/** Optional whole number ≥ min (numbers or numeric text); anything else is ignored with a warning. */
function wholeField(value, name, at, warnings, min = 0) {
  if (value == null || value === '') return null;
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min) {
    warnings.push(`${at}: "${name}" should be a whole number of ${min} or more; ignored.`);
    return null;
  }
  return n;
}

// Loadouts: a weapon's builds -------------------------------------------------------------

export const BUILD_RANGES = ['short', 'medium', 'long'];
export const TIERS = ['S', 'A', 'B', 'C', 'D'];

/** Optional tier letter S, A, B, C or D (any case); anything else is ignored with a warning. */
function tierField(value, at, warnings) {
  if (value == null || value === '') return '';
  const t = str(value).toUpperCase();
  if (TIERS.includes(t)) return t;
  warnings.push(`${at}: "tier" should be one of ${TIERS.join(', ')}; ignored.`);
  return '';
}

/**
 * A group's "builds": up to one per range, each
 * { range, attachments: [{ slot, name, level? }], why, pair, source: { name, url, date }, derived }.
 * A build without a known range, a second build for the same range or a
 * build without a usable attachment is dropped (an error, so
 * tools/validate.mjs fails); smaller slips are fixed with a warning.
 */
function buildsField(value, at, errors, warnings) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    errors.push(`${at}: "builds" should be a list; ignored.`);
    return [];
  }
  const out = [];
  value.forEach((b, i) => {
    const bat = `${at} build #${i + 1}`;
    if (!isObj(b)) return errors.push(`${bat} is not an object; skipped.`);
    const range = str(b.range).toLowerCase();
    if (!BUILD_RANGES.includes(range)) return errors.push(`${bat}: "range" should be one of ${BUILD_RANGES.join(', ')} (got "${str(b.range)}"); skipped.`);
    if (out.some((o) => o.range === range)) return errors.push(`${bat}: a second "${range}" build; skipped. One build per range.`);
    const rat = `${at} ${range} build`;
    const attachments = [];
    (Array.isArray(b.attachments) ? b.attachments : []).forEach((a, ai) => {
      const slot = isObj(a) ? str(a.slot) : '';
      const name = isObj(a) ? str(a.name) : '';
      if (!slot || !name) return errors.push(`${rat}: attachment #${ai + 1} needs a "slot" and a "name"; skipped.`);
      attachments.push({ slot, name, level: wholeField(a.level, 'level', `${rat} attachment "${name}"`, warnings, 0) });
    });
    if (!attachments.length) return errors.push(`${rat}: no attachments; skipped.`);
    let source = null;
    if (b.source != null) {
      const s = typeof b.source === 'string' ? { name: b.source } : isObj(b.source) ? b.source : null;
      if (!s) warnings.push(`${rat}: "source" should be { "name", "url", "date" }; ignored.`);
      else {
        let url = str(s.url);
        if (url && !isWebUrl(url)) {
          warnings.push(`${rat}: source "url" must start with http:// or https://; ignored.`);
          url = '';
        }
        const name = str(s.name);
        if (name || url) source = { name: name || url, url, date: str(s.date) };
      }
    }
    out.push({ range, attachments, why: text(b.why), pair: text(b.pair), source, derived: b.derived === true });
  });
  // Always short → medium → long, whatever the file's order.
  return out.sort((a, b) => BUILD_RANGES.indexOf(a.range) - BUILD_RANGES.indexOf(b.range));
}

/** Optional percentage 0–100 (decimals allowed, "12.5%" tolerated); anything else is ignored with a warning. */
function pctField(value, name, at, warnings) {
  if (value == null || value === '') return null;
  const n = typeof value === 'string' ? Number(value.trim().replace(/%$/, '')) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100) {
    warnings.push(`${at}: "${name}" should be a number from 0 to 100; ignored.`);
    return null;
  }
  return n;
}

/** Story gates on an item, group or guide: { after, afterPct } (null when absent). */
function gateFields(raw, at, warnings) {
  return {
    after: wholeField(raw.after, 'after', at, warnings, 0),
    afterPct: pctField(raw.afterPct, 'afterPct', at, warnings),
  };
}

const HASH_RE = /^[0-9a-z]{1,12}$/;

/**
 * "story.scan": the game can be set up from pictures of the player's screen
 * (js/scan.js). true, or { help: ["one short line", …] }: what to photograph,
 * shown above the picture button (at most 6 lines of 200 characters).
 * → { help: [lines] } or null (no picture reading).
 */
function normalizeScan(raw, warnings) {
  if (raw == null || raw === false) return null;
  if (raw === true) return { help: [] };
  if (!isObj(raw)) {
    warnings.push('"story.scan" should be true or { "help": ["…"] }; ignored.');
    return null;
  }
  for (const k of Object.keys(raw)) if (k !== 'help') warnings.push(`"story.scan.${k}" is not a known option; ignored.`);
  let help = [];
  if (typeof raw.help === 'string') help = [raw.help];
  else if (Array.isArray(raw.help)) help = raw.help;
  else if (raw.help != null) warnings.push('"story.scan.help" should be a list of short lines; ignored.');
  const lines = [];
  help.forEach((h, i) => {
    const line = typeof h === 'string' ? h.trim() : '';
    if (!line) return warnings.push(`"story.scan.help" line #${i + 1} is not text; skipped.`);
    if (line.length > 200) warnings.push(`"story.scan.help" line #${i + 1} is longer than 200 characters; cut.`);
    lines.push(line.slice(0, 200));
  });
  if (lines.length > 6) warnings.push(`"story.scan.help" has ${lines.length} lines; only the first 6 are shown.`);
  return { help: lines.slice(0, 6) };
}

/**
 * "story": { pctHint, scan, missions: [{ h: hash | [hashes], pct }] } → { pctHint, scan,
 * missions: [{ h: [hashes], pct, given }], byHash: Map(hash → position, 1-based) }.
 * A missing pct is spread evenly between its neighbours (0 before the first
 * mission, 100 after the last), so with none given mission n of N is n/N*100.
 */
function normalizeStory(raw, warnings) {
  if (raw == null) return null;
  if (!isObj(raw)) {
    warnings.push('"story" should be an object with a "missions" array; ignored.');
    return null;
  }
  const pctHint = lineField(raw.pctHint, 'pctHint', '"story"', warnings);
  const scan = normalizeScan(raw.scan, warnings);
  const missions = [];
  list(raw.missions, '"story.missions"', warnings).forEach((m, i) => {
    const at = `Story mission #${i + 1}`;
    const h = isObj(m) ? m.h : m;
    const all = (Array.isArray(h) ? h : [h]).map((x) => str(x).toLowerCase()).filter(Boolean);
    const good = [...new Set(all.filter((x) => HASH_RE.test(x)))];
    if (good.length < all.length) warnings.push(`${at}: "h" should only hold hashes like "k3j2h1" (from tools/hash-missions.mjs); the others were ignored.`);
    if (!good.length) warnings.push(`${at} has no hash in "h": it still counts as a mission, but typing its name can't find it.`);
    const pct = isObj(m) ? pctField(m.pct, 'pct', at, warnings) : null;
    missions.push({ h: good, pct, given: pct != null });
  });
  // Fill missing percentages between the known ones (position 0 = 0%, the last mission = 100% unless given).
  const N = missions.length;
  const anchors = [[0, 0]];
  missions.forEach((m, i) => m.given && anchors.push([i + 1, m.pct]));
  if (N && !missions[N - 1].given) anchors.push([N, 100]);
  for (let k = 0; k < anchors.length - 1; k++) {
    const [pa, va] = anchors[k];
    const [pb, vb] = anchors[k + 1];
    for (let p = pa + 1; p < pb; p++) missions[p - 1].pct = va + ((vb - va) * (p - pa)) / (pb - pa);
    if (pb === N && !missions[N - 1].given) missions[N - 1].pct = 100;
    if (vb < va) warnings.push(`Story mission #${pb}: "pct" ${vb} is lower than an earlier mission's; missions should be in play order.`);
  }
  const byHash = new Map();
  missions.forEach((m, i) => {
    for (const h of m.h) {
      if (byHash.has(h)) warnings.push(`Story mission #${i + 1}: hash "${h}" is also mission #${byHash.get(h)}; typing that name finds the first one.`);
      else byHash.set(h, i + 1);
    }
  });
  return { pctHint, scan, missions, byHash };
}

/** "activities": [{ id, title, pref }] → { activities, activityById }. pref: "love" / "no", used until the player picks his own. */
function normalizeActivities(raw, errors, warnings) {
  const activities = [];
  const activityById = new Map();
  list(raw, '"activities"', warnings).forEach((a, i) => {
    const at = `Activity #${i + 1}`;
    if (typeof a === 'string') a = { id: a, title: a };
    if (!isObj(a)) return errors.push(`${at} is not an object; skipped.`);
    const id = str(a.id);
    if (!id) return errors.push(`${at} ("${str(a.title)}") has no "id"; skipped.`);
    if (activityById.has(id)) return errors.push(`Duplicate activity id "${id}"; the second one was skipped.`);
    if (!str(a.title)) warnings.push(`Activity "${id}" has no "title"; using its id.`);
    let pref = null;
    if (a.pref != null && a.pref !== '') {
      const p = str(a.pref).toLowerCase();
      if (p === 'love' || p === 'no') pref = p;
      else warnings.push(`Activity "${id}": "pref" should be "love" or "no"; ignored.`);
    }
    const act = { id, title: str(a.title) || id, order: activities.length, pref };
    activities.push(act);
    activityById.set(id, act);
  });
  return { activities, activityById };
}

function list(value, name, warnings) {
  if (value == null) return [];
  if (Array.isArray(value)) return value;
  warnings.push(`${name} should be an array; it was ignored.`);
  return [];
}

function uniqueId(id, taken) {
  let n = 2;
  while (taken.has(`${id}-${n}`)) n++;
  return `${id}-${n}`;
}

/**
 * Game artwork in index.json ("cover", "hero"): an https:// link or a path
 * relative to games/. Anything else is ignored with a warning.
 */
function artRef(value, name, id, warnings) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') {
    warnings.push(`"${id}": "${name}" should be an https:// link to a picture; ignored.`);
    return '';
  }
  const s = value.trim();
  if (/^https:\/\//i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//')) {
    warnings.push(`"${id}": "${name}" must be an https:// link (or a path relative to games/); ignored.`);
    return '';
  }
  if (!/\.(png|jpe?g|webp|gif|avif)$/i.test(s)) {
    warnings.push(`"${id}": "${name}" "${s}" is not a png/jpg/webp/gif/avif picture; ignored.`);
    return '';
  }
  return s;
}

/** games/index.json → { games: [{ id, title, platform, status, accent, cover, hero, order }], errors, warnings } */
export function normalizeIndex(raw) {
  const errors = [];
  const warnings = [];
  const arr = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.games) ? raw.games : null;
  if (!arr) {
    errors.push('games/index.json must be a JSON array: [ { "id": ..., "title": ... } ].');
    return { games: [], errors, warnings };
  }
  const seen = new Set();
  const games = [];
  arr.forEach((g, i) => {
    const at = `index.json entry #${i + 1}`;
    if (!isObj(g)) return errors.push(`${at} is not an object; skipped.`);
    const id = str(g.id);
    if (!id) return errors.push(`${at} has no "id"; skipped.`);
    if (!SAFE_GAME_ID.test(id)) {
      return errors.push(`${at}: game id "${id}" may only use letters, numbers, "-", "_" and "."; skipped.`);
    }
    if (seen.has(id)) return errors.push(`Duplicate game id "${id}" in index.json; the second one was skipped.`);
    seen.add(id);
    const status = normStatus(g.status);
    if (g.status != null && !status) {
      warnings.push(`"${id}": unknown status "${g.status}"; using "not-started".`);
    }
    let accent = str(g.accent);
    if (accent && !HEX.test(accent)) {
      warnings.push(`"${id}": accent "${accent}" is not a hex colour like "#3fa9f5"; using the default.`);
      accent = '';
    }
    if (!str(g.title)) warnings.push(`"${id}" has no "title".`);
    games.push({
      id,
      title: str(g.title) || id,
      platform: str(g.platform),
      status: status || 'not-started',
      accent: accent || DEFAULT_ACCENT,
      // Optional artwork: portrait box art (600x900) and a wide banner.
      cover: artRef(g.cover, 'cover', id, warnings),
      hero: artRef(g.hero, 'hero', id, warnings),
      order: games.length,
    });
  });
  return { games, errors, warnings };
}

function normalizeSteps(g, gid, errors, warnings) {
  const steps = [];
  const stepById = new Map();
  list(g.steps, `"steps" in guide "${gid}"`, warnings).forEach((s, i) => {
    const at = `Guide "${gid}" step #${i + 1}`;
    if (!isObj(s)) return errors.push(`${at} is not an object; skipped.`);
    let sid = str(s.id);
    if (!sid) {
      sid = `step-${i + 1}`;
      if (stepById.has(sid)) sid = uniqueId(sid, stepById);
      warnings.push(`${at} has no "id"; using "${sid}". Give every step a fixed id so ticks survive edits.`);
    }
    if (stepById.has(sid)) return errors.push(`${at}: duplicate step id "${sid}"; skipped.`);
    let video = str(s.video);
    if (video && !isWebUrl(video)) {
      warnings.push(`${at}: "video" must start with http:// or https://; ignored.`);
      video = '';
    }
    const yt = video ? parseYouTube(video) : null;
    if (video && !yt && /youtu\.?be/i.test(video)) {
      warnings.push(`${at}: "video" looks like YouTube but has no video id; it opens as a plain link.`);
    }
    let videoEnd = null;
    if (s.videoEnd != null) {
      const start = yt ? yt.start : 0;
      if (!video) warnings.push(`${at}: "videoEnd" without a "video"; ignored.`);
      else if (typeof s.videoEnd !== 'number' || !Number.isFinite(s.videoEnd)) {
        warnings.push(`${at}: "videoEnd" must be a number of seconds (like 60); ignored.`);
      } else if (s.videoEnd <= start) {
        warnings.push(`${at}: "videoEnd" (${s.videoEnd}) must be greater than the start (${start}s); ignored.`);
      } else videoEnd = s.videoEnd;
    }
    let options = [];
    if (Array.isArray(s.options)) options = s.options.map(text).filter((o) => o.trim());
    else if (typeof s.options === 'string' && s.options.trim()) options = [s.options];
    else if (s.options != null) warnings.push(`${at}: "options" should be an array of strings; ignored.`);
    const step = {
      id: sid,
      title: str(s.title) || `Step ${i + 1}`,
      where: str(s.where),
      text: text(s.text),
      image: imageRef(s.image, at, warnings),
      alt: str(s.alt),
      video,
      // In-app clip: { id, start, end } for YouTube links, else null.
      clip: yt ? { id: yt.id, start: yt.start, end: videoEnd ?? yt.end } : null,
      videoEnd,
      options,
      index: steps.length,
    };
    steps.push(step);
    stepById.set(sid, step);
  });
  return { steps, stepById };
}

/**
 * games/<id>.json → { game, errors, warnings }.
 * errors = something was skipped; warnings = something was fixed up.
 */
export function normalizeGame(raw, expectedId = '') {
  const errors = [];
  const warnings = [];
  if (!isObj(raw)) {
    errors.push('The game file must contain a JSON object: { "id": ..., "sections": [...] }.');
    raw = {};
  }
  const fileId = str(raw.id);
  if (!fileId) warnings.push('The file has no "id".');
  else if (expectedId && fileId !== expectedId) {
    warnings.push(`"id" is "${fileId}" but index.json calls this game "${expectedId}"; using "${expectedId}".`);
  }
  const id = expectedId || fileId;

  // Open-world games: the main story as hashes, and the kinds of activity.
  const story = normalizeStory(raw.story, warnings);
  const { activities, activityById } = normalizeActivities(raw.activities, errors, warnings);
  let gated = 0; // things with "after" / "afterPct" / "before" (they only work in "openworld")

  // Guides first, so item "guide" links can be checked.
  const guides = [];
  const guideById = new Map();
  list(raw.guides, '"guides"', warnings).forEach((g, i) => {
    const at = `Guide #${i + 1}`;
    if (!isObj(g)) return errors.push(`${at} is not an object; skipped.`);
    const gid = str(g.id);
    if (!gid) return errors.push(`${at} ("${str(g.title)}") has no "id"; skipped.`);
    if (guideById.has(gid)) return errors.push(`Duplicate guide id "${gid}"; the second one was skipped.`);
    if (!str(g.title)) warnings.push(`Guide "${gid}" has no "title".`);
    const kindRaw = str(g.kind).toLowerCase();
    let kind = kindRaw === 'walkthrough' ? 'walkthrough' : 'page';
    if (kindRaw && kindRaw !== 'walkthrough' && kindRaw !== 'page') {
      warnings.push(`Guide "${gid}": unknown kind "${g.kind}"; treated as "page".`);
    }
    if (!kindRaw && Array.isArray(g.steps)) kind = 'walkthrough';
    const guide = {
      id: gid,
      title: str(g.title) || gid,
      category: str(g.category),
      kind,
      body: text(g.body),
      // Optional picture for the guide's card (e.g. the weapon of a class).
      image: imageRef(g.image, `Guide "${gid}"`, warnings),
      intro: text(g.intro),
      steps: [],
      stepById: new Map(),
      order: guides.length,
      // Open world: shown once the story is far enough (see js/progress.js).
      ...gateFields(g, `Guide "${gid}"`, warnings),
    };
    if (guide.after != null || guide.afterPct != null) gated++;
    if (kind === 'walkthrough') {
      Object.assign(guide, normalizeSteps(g, gid, errors, warnings));
      if (!guide.intro && guide.body) guide.intro = guide.body;
      if (!guide.steps.length) warnings.push(`Walkthrough "${gid}" has no steps.`);
    } else if (g.steps != null) {
      warnings.push(`Guide "${gid}" has "steps" but is not "kind": "walkthrough"; steps ignored.`);
    }
    guides.push(guide);
    guideById.set(gid, guide);
  });

  const sections = [];
  const items = [];
  const byId = new Map();
  const groupByKey = new Map();
  const sectionIds = new Set();

  list(raw.sections, '"sections"', warnings).forEach((s, si) => {
    if (!isObj(s)) return errors.push(`Section #${si + 1} is not an object; skipped.`);
    let sid = str(s.id);
    if (!sid) {
      sid = `section-${si + 1}`;
      warnings.push(`Section #${si + 1} ("${str(s.title)}") has no "id"; using "${sid}".`);
    }
    if (sectionIds.has(sid)) {
      const n = uniqueId(sid, sectionIds);
      warnings.push(`Duplicate section id "${sid}"; using "${n}".`);
      sid = n;
    }
    sectionIds.add(sid);
    const section = { id: sid, title: str(s.title) || sid, groups: [], items: [] };
    const groupIds = new Set();

    list(s.groups, `"groups" in section "${sid}"`, warnings).forEach((g, gi) => {
      if (!isObj(g)) return errors.push(`Group #${gi + 1} in section "${sid}" is not an object; skipped.`);
      let gid = str(g.id);
      if (!gid) {
        gid = `group-${gi + 1}`;
        warnings.push(`Group #${gi + 1} ("${str(g.title)}") in section "${sid}" has no "id"; using "${gid}".`);
      }
      if (groupIds.has(gid)) {
        const n = uniqueId(gid, groupIds);
        warnings.push(`Duplicate group id "${gid}" in section "${sid}"; using "${n}".`);
        gid = n;
      }
      groupIds.add(gid);
      const gat = `Group "${sid}/${gid}"`;
      const group = {
        id: gid,
        key: `${sid}/${gid}`,
        title: str(g.title) || gid,
        // Optional: heading the group is listed under in a picker ("SMG"),
        // its picture (e.g. a weapon icon) and a one-line note.
        class: lineField(g.class, 'class', gat, warnings),
        image: imageRef(g.image, gat, warnings),
        note: lineField(g.note, 'note', gat, warnings),
        // Optional: a short tip for this group, and the id of a guide shown as a pop-up from its page.
        tip: text(g.tip),
        help: lineField(g.help, 'help', gat, warnings),
        // Loadouts (optional): a weapon's tier (S to D), one-sentence role, its
        // builds (one per range) and the note shown when it has none.
        tier: tierField(g.tier, gat, warnings),
        role: lineField(g.role, 'role', gat, warnings),
        builds: buildsField(g.builds, gat, errors, warnings),
        buildsNote: text(g.buildsNote).trim(),
        // Open world: a gate here applies to every item of the group.
        ...gateFields(g, gat, warnings),
        section,
        items: [],
      };
      if (group.after != null || group.afterPct != null) gated++;

      list(g.items, `"items" in group "${group.key}"`, warnings).forEach((it, ii) => {
        const at = `${group.key} item #${ii + 1}`;
        if (!isObj(it)) return errors.push(`${at} is not an object; skipped.`);
        const iid = str(it.id);
        if (!iid) return errors.push(`${at} ("${str(it.title)}") has no "id"; skipped.`);
        if (byId.has(iid)) {
          return errors.push(`Duplicate item id "${iid}" (${at}); skipped. Item ids must be unique within a game.`);
        }
        let type = str(it.type).toLowerCase() || 'check';
        if (type !== 'check' && type !== 'counter') {
          warnings.push(`Item "${iid}": unknown type "${it.type}"; treated as "check".`);
          type = 'check';
        }
        let target = null;
        if (type === 'counter') {
          const t = Math.floor(Number(it.target));
          if (Number.isFinite(t) && t >= 1) target = t;
          else {
            warnings.push(`Item "${iid}": a counter needs a "target" of 1 or more; treated as "check".`);
            type = 'check';
          }
        }
        let priority = null;
        if (it.priority != null && it.priority !== '') {
          const p = Number(it.priority);
          if (Number.isFinite(p)) priority = p;
          else warnings.push(`Item "${iid}": "priority" must be a number; ignored.`);
        }
        let guide = str(it.guide) || null;
        if (guide && !guideById.has(guide)) {
          warnings.push(`Item "${iid}": guide "${guide}" does not exist; link removed.`);
          guide = null;
        }
        let tags = [];
        if (Array.isArray(it.tags)) tags = it.tags.map(str).filter(Boolean);
        else if (typeof it.tags === 'string' && it.tags.trim()) tags = [it.tags.trim()];
        else if (it.tags != null) warnings.push(`Item "${iid}": "tags" should be an array of strings; ignored.`);
        if (!str(it.title)) warnings.push(`Item "${iid}" has no "title".`);
        // Open world: story gates, expiry, kind of activity and how much it's worth doing.
        const iat = `Item "${iid}"`;
        const gate = gateFields(it, iat, warnings);
        const before = wholeField(it.before, 'before', iat, warnings, 1);
        if (gate.after != null || gate.afterPct != null || before != null || it.inStory === true || it.first === true) gated++;
        const after = Math.max(gate.after ?? 0, group.after ?? 0);
        if (before != null && before <= after) warnings.push(`${iat}: "before" (${before}) is not after "after" (${after}), so it expires before it shows up.`);
        let activity = lineField(it.activity, 'activity', iat, warnings) || null;
        if (activity && !activityById.has(activity)) {
          warnings.push(`${iat}: activity "${activity}" is not in "activities"; ignored.`);
          activity = null;
        }
        // A pickup only found inside an upcoming story mission (a unique weapon): kept out of
        // suggestions, lists and counts; Play offers it behind a closed "hints" row.
        let inStory = false;
        if (it.inStory != null) {
          if (typeof it.inStory === 'boolean') inStory = it.inStory;
          else warnings.push(`${iat}: "inStory" should be true or false; ignored.`);
        }
        if (inStory && before == null) warnings.push(`${iat}: "inStory" without "before" (the mission it's inside) never expires.`);
        // A quick one-time thing to do before anything else (e.g. the driving settings): suggested right after pinned and leaving-soon items.
        let first = false;
        if (it.first != null) {
          if (typeof it.first === 'boolean') first = it.first;
          else warnings.push(`${iat}: "first" should be true or false; ignored.`);
        }
        let value = 2;
        if (it.value != null && it.value !== '') {
          const v = Number(it.value);
          if ([1, 2, 3].includes(v)) value = v;
          else warnings.push(`${iat}: "value" should be 1 (don't miss), 2 (great) or 3 (nice to have); using 2.`);
        }
        const item = {
          id: iid,
          title: str(it.title) || iid,
          detail: text(it.detail),
          priority,
          guide,
          autoComplete: it.autoComplete !== false,
          tags,
          type,
          target,
          image: imageRef(it.image, `Item "${iid}"`, warnings),
          // Optional: one short line saying where or how to do it ("Shipment, Hardpoint").
          tip: lineField(it.tip, 'tip', `Item "${iid}"`, warnings),
          after: gate.after,
          afterPct: gate.afterPct,
          before,
          activity,
          value,
          inStory,
          first,
          order: items.length,
          section,
          group,
        };
        items.push(item);
        byId.set(iid, item);
        group.items.push(item);
        section.items.push(item);
      });
      section.groups.push(group);
      groupByKey.set(group.key, group);
    });
    sections.push(section);
  });

  // Guides belong to the section whose title (or id) equals their category.
  const catKey = (v) => fold(v).trim();
  for (const sec of sections) {
    const keys = new Set([catKey(sec.title), catKey(sec.id)]);
    sec.guides = guides.filter((g) => g.category && keys.has(catKey(g.category)));
  }
  for (const g of guides) {
    g.sectionId = sections.find((sec) => sec.guides.includes(g))?.id || null;
    g.items = items.filter((it) => it.guide === g.id); // checklist items that point at this guide
  }

  const layout = normalizeLayout(raw.layout, guides, warnings, sections);
  if (layout.type === 'maps' && !layout.guessed) {
    for (const g of guides) {
      if (!g.sectionId) {
        warnings.push(
          `Guide "${g.id}": category "${g.category}" matches no section title, so with "layout": "maps" it only shows under "Other guides".`
        );
      }
    }
  }

  const missionCount = story?.missions.length || 0;
  if (layout.type === 'openworld') {
    // Plain checklists: an item's detail is never read as camo levels or a chain.
    for (const g of groupByKey.values()) g.plain = true;
    if (!missionCount) warnings.push('"layout": "openworld" without "story.missions": only "afterPct" gates work, using the % the player types.');
    const tooLate = (t, what) => {
      if (missionCount && t.after != null && t.after > missionCount) {
        warnings.push(`${what}: "after" is ${t.after} but the story has ${missionCount} missions, so it never shows.`);
      }
    };
    for (const g of guides) tooLate(g, `Guide "${g.id}"`);
    for (const g of groupByKey.values()) tooLate(g, `Group "${g.key}"`);
    for (const it of items) tooLate(it, `Item "${it.id}"`);
  } else {
    if (gated) warnings.push(`${gated} thing(s) have "after", "afterPct", "before", "inStory" or "first": these only work with "layout": "openworld"; ignored.`);
    if (story) warnings.push('"story" only works with "layout": "openworld"; ignored.');
  }

  return {
    game: {
      id,
      title: str(raw.title),
      layout,
      sections,
      items,
      byId,
      groupByKey,
      guides,
      guideById,
      story: story || { pctHint: '', scan: null, missions: [], byHash: new Map() },
      activities,
      activityById,
      builds: buildsMeta(raw.builds, warnings),
    },
    errors,
    warnings,
  };
}

/** Top-level "builds": { "asOf": "Season 1, update of …" } (or just that text); null when absent. */
function buildsMeta(value, warnings) {
  if (value == null) return null;
  if (!isObj(value) && typeof value !== 'string') {
    warnings.push('"builds" should be { "asOf": "…" }; ignored.');
    return null;
  }
  return { asOf: typeof value === 'string' ? str(value) : str(value.asOf) };
}

/**
 * "layout": "maps" | "loadouts" | "story", or an object
 * { type, order: [categories], cards: [categories], checklist: "label", picker: "label" }.
 */
export function normalizeLayout(raw, guides = [], warnings = [], sections = []) {
  const out = { type: 'story', order: [], cards: null, checklist: '', picker: '', guessed: false };
  if (raw == null) {
    // No "layout": guess. Class/loadout guide categories → loadouts; every
    // section having its own guides (category = section title) → maps.
    out.guessed = true;
    if (guides.some((g) => /class|loadout/i.test(g.category))) out.type = 'loadouts';
    else if (sections.length >= 2 && sections.every((s) => s.guides?.length)) out.type = 'maps';
    return finishLayout(out, guides);
  }
  const obj = typeof raw === 'string' ? { type: raw } : isObj(raw) ? raw : null;
  if (!obj) {
    warnings.push('"layout" should be "story", "maps", "loadouts", "openworld" or an object with a "type"; ignored.');
    return finishLayout(out, guides);
  }
  const type = str(obj.type).toLowerCase();
  if (!type) warnings.push('"layout" has no "type"; using "story".');
  else if (!LAYOUTS.includes(type)) warnings.push(`Unknown layout type "${obj.type}"; using "story". Use one of: ${LAYOUTS.join(', ')}.`);
  else out.type = type;
  const strList = (v, name) => {
    if (v == null) return null;
    if (!Array.isArray(v)) {
      warnings.push(`"layout.${name}" should be an array of guide categories; ignored.`);
      return null;
    }
    return v.map(str).filter(Boolean);
  };
  out.order = strList(obj.order, 'order') || [];
  out.cards = strList(obj.cards, 'cards');
  if (obj.checklist != null && typeof obj.checklist !== 'string') warnings.push('"layout.checklist" should be a short text; ignored.');
  else out.checklist = str(obj.checklist);
  if (obj.picker != null && typeof obj.picker !== 'string') warnings.push('"layout.picker" should be a short text; ignored.');
  else out.picker = str(obj.picker);
  for (const k of Object.keys(obj)) {
    if (!LAYOUT_KEYS.includes(k)) warnings.push(`"layout.${k}" is not a known layout option; ignored.`);
  }
  const cats = new Set(guides.map((g) => g.category).filter(Boolean));
  for (const [name, list] of [
    ['order', out.order],
    ['cards', out.cards || []],
  ]) {
    for (const c of list) if (!cats.has(c)) warnings.push(`"layout.${name}" names category "${c}", but no guide has that category.`);
  }
  return finishLayout(out, guides);
}

function finishLayout(out, guides) {
  // Default class-card categories: any category with "class" or "loadout" in its name.
  if (!out.cards) {
    out.cards = [...new Set(guides.map((g) => g.category).filter((c) => /class|loadout/i.test(c)))];
  }
  if (!out.checklist) out.checklist = 'Checklist';
  if (!out.picker) out.picker = 'Maps';
  return out;
}

/**
 * Guide categories in display order: layout.order first, then (loadouts)
 * "start…" categories, then class-card categories, then the rest in file order.
 */
export function categoryOrder(game, guides = game.guides) {
  const seen = [];
  for (const g of guides) if (!seen.includes(g.category)) seen.push(g.category);
  const pos = new Map(seen.map((c, i) => [c, i]));
  const base = game.layout.order.length;
  const rank = (c) => {
    const i = game.layout.order.indexOf(c);
    if (i >= 0) return i;
    if (c === '') return base + 100000;
    if (game.layout.type === 'loadouts') {
      if (/^start/i.test(c)) return base + 1;
      if (game.layout.cards.includes(c)) return base + 2;
    }
    return base + 10 + pos.get(c);
  };
  return [...seen].sort((a, b) => rank(a) - rank(b) || pos.get(a) - pos.get(b));
}

/** Folded search text for an item (cached on the item). */
export function itemSearchText(it) {
  if (it._s == null) {
    it._s = fold([it.title, it.detail, it.tags.join(' '), it.group.title, it.group.class, it.section.title].join('\n'));
  }
  return it._s;
}

/** Folded search text for a guide, including walkthrough steps (cached). */
export function guideSearchText(g) {
  if (g._s == null) {
    const steps = g.steps.map((s) => [s.title, s.where, s.text, s.options.join(' ')].join(' '));
    g._s = fold([g.title, g.category, g.body, g.intro, ...steps].join('\n'));
  }
  return g._s;
}
