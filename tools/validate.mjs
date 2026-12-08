#!/usr/bin/env node
// Check the game files before publishing them.
//
//   node tools/validate.mjs            (checks this app's games/ folder)
//   node tools/validate.mjs path/to/Game\ Tracker
//   node tools/validate.mjs games/sample-openworld.json   (one game file, listed in index.json or not)
//
// Uses the same rules as the app (js/content.js): ids, "layout", game art
// ("cover" / "hero" in index.json: https:// or an existing local picture), step
// "video" / "videoEnd" (a number of seconds greater than the video's &t=
// start), pictures ("image" on steps, groups and items: a path relative to
// games/ or an https:// link) and the rest. Also checks that local pictures exist, that
// [text](guide:id) links point at real guides, and that YouTube links in
// text can be played in the app. Open-world games ("layout": "openworld"):
// story hashes, gates, "before", "first" (true or false), activities (and
// their starting "pref": "love" or "no"), "story.scan" (set up from pictures
// of the screen: true or { "help": [lines] }), and
// links whose text shows before the guide they point at opens. Loadouts
// games: weapon builds (range, attachments, source link, tier).
// Exit code 1 when something would be skipped by the app.
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeIndex, normalizeGame } from '../js/content.js';
import { parseYouTube } from '../js/util.js';
import { gateOf } from '../js/progress.js';

const arg = process.argv[2] || '';
const singleFile = /\.json$/i.test(arg) ? path.resolve(arg) : '';
const appDir = singleFile
  ? path.resolve(path.dirname(singleFile), '..')
  : arg
    ? path.resolve(arg)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gamesDir = singleFile ? path.dirname(singleFile) : path.join(appDir, 'games');

let errorCount = 0;
let warningCount = 0;
const report = (file, errors, warnings) => {
  errorCount += errors.length;
  warningCount += warnings.length;
  const status = errors.length ? 'PROBLEMS' : warnings.length ? 'warnings' : 'ok';
  console.log(`\n${file}: ${status}`);
  for (const e of errors) console.log(`  ✗ ${e}`);
  for (const w of warnings) console.log(`  ! ${w}`);
};

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file) {
  const text = await readFile(file, 'utf8');
  return JSON.parse(text);
}

const IMG_MD = /!\[[^\]\n]*\]\(\s*<?([^\s()<>]+)/g;
const GUIDE_LINK = /\]\(\s*guide:([^\s)]+)\s*\)/g;
const YT_LINK = /https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\/[^\s)<>]*/gi;

function markdownSources(game) {
  const out = [];
  for (const it of game.items) if (it.detail) out.push([`item "${it.id}"`, it.detail]);
  for (const g of game.guides) {
    if (g.body) out.push([`guide "${g.id}"`, g.body]);
    if (g.intro) out.push([`guide "${g.id}" intro`, g.intro]);
    for (const s of g.steps) {
      if (s.text) out.push([`guide "${g.id}" step "${s.id}"`, s.text]);
      s.options.forEach((o, i) => out.push([`guide "${g.id}" step "${s.id}" option ${i + 1}`, o]));
    }
  }
  return out;
}

async function checkMedia(game, warnings) {
  const pics = [];
  for (const [where, src] of markdownSources(game)) {
    for (const m of src.matchAll(IMG_MD)) pics.push([where, m[1]]);
    for (const m of src.matchAll(GUIDE_LINK)) {
      if (!game.guideById.has(decodeURIComponent(m[1]))) warnings.push(`${where}: link to unknown guide "${m[1]}".`);
    }
    for (const m of src.matchAll(YT_LINK)) {
      if (!parseYouTube(m[0])) warnings.push(`${where}: YouTube link without a video id (opens YouTube instead of playing here): ${m[0]}`);
    }
  }
  for (const g of game.guides) for (const s of g.steps) if (s.image) pics.push([`guide "${g.id}" step "${s.id}"`, s.image]);
  // Group pictures (e.g. weapon icons) and item pictures (e.g. camo swatches).
  // Bad schemes were already dropped (with a warning) by js/content.js.
  for (const sec of game.sections) for (const g of sec.groups) if (g.image) pics.push([`group "${g.key}"`, g.image]);
  for (const it of game.items) if (it.image) pics.push([`item "${it.id}"`, it.image]);
  for (const [where, src] of pics) {
    // https:// links are fine (not fetched here); http:// and other schemes are not.
    if (/^https:\/\//i.test(src)) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
      warnings.push(`${where}: picture "${src}" must be a relative path or an https:// link.`);
      continue;
    }
    const rel = src.replace(/^\.?\/+/, '').replace(/^games\//, '');
    if (!/\.(png|jpe?g|webp|gif|svg|avif)$/i.test(rel)) warnings.push(`${where}: "${src}" is not a png/jpg/webp/gif/svg/avif file.`);
    if (!(await exists(path.join(gamesDir, decodeURI(rel))))) warnings.push(`${where}: picture not found: games/${rel}`);
  }
}

// Open world: things a player could see before the story reaches them.
function checkOpenWorld(game, warnings) {
  if (game.layout.type !== 'openworld') return '';
  const opensLater = (from, to) => {
    const a = gateOf(from);
    const b = gateOf(to);
    return b.n > a.n || b.pct > a.pct;
  };
  const sources = [];
  for (const it of game.items) if (it.detail) sources.push([`Item "${it.id}"`, it, it.detail]);
  for (const g of game.guides) {
    for (const t of [g.body, g.intro, ...g.steps.map((s) => s.text)]) if (t) sources.push([`Guide "${g.id}"`, g, t]);
  }
  for (const [where, from, src] of sources) {
    for (const m of src.matchAll(/\[([^\]\n]*)\]\(\s*guide:([^\s)]+)\s*\)/g)) {
      const to = game.guideById.get(decodeURIComponent(m[2]));
      if (to && opensLater(from, to)) {
        warnings.push(`${where}: its link text "${m[1]}" shows before guide "${to.id}" opens; make sure it gives nothing away.`);
      }
    }
  }
  for (const a of game.activities) {
    if (!game.items.some((it) => it.activity === a.id)) warnings.push(`Activity "${a.id}" has no items.`);
  }
  for (const it of game.items) {
    if (it.inStory && !gateOf(it).n && !gateOf(it).pct) {
      warnings.push(`Item "${it.id}": "inStory" with no "after": it is offered as a hint from the very start.`);
    }
    if (it.inStory && it.first) warnings.push(`Item "${it.id}": "first" does nothing on an "inStory" pickup (never suggested).`);
  }
  const scan = game.story.scan;
  if (scan && !scan.help.length) warnings.push('"story.scan" has no "help" lines: the picture screen won\'t say what to photograph.');
  const normal = game.items.filter((it) => !it.inStory);
  const later = normal.filter((it) => { const g = gateOf(it); return g.n || g.pct; }).length;
  const expiring = normal.filter((it) => it.before != null).length;
  const noAct = normal.filter((it) => !it.activity).length;
  const inStory = game.items.length - normal.length;
  const firsts = normal.filter((it) => it.first).length;
  const prefs = game.activities.filter((a) => a.pref).map((a) => `${a.id} ${a.pref}`);
  return `  open world: ${game.story.missions.length} story missions, ${game.activities.length} activities${prefs.length ? ` (starting prefs: ${prefs.join(', ')})` : ''}, ${later} items open later, ${expiring} expire${
    noAct ? `, ${noAct} without an activity` : ''
  }${inStory ? `, ${inStory} story pickups (inStory)` : ''}${firsts ? `, ${firsts} to do first` : ''}${
    scan ? `, set up from pictures (${scan.help.length} help line${scan.help.length === 1 ? '' : 's'})` : ''
  }`;
}

async function checkFile(file, id) {
  const rel = path.relative(appDir, file) || file;
  let raw;
  try {
    raw = await readJson(file);
  } catch (err) {
    report(rel, [err.code === 'ENOENT' ? 'File not found.' : `Not valid JSON: ${err.message}`], []);
    return;
  }
  const { game, errors, warnings } = normalizeGame(raw, id);
  await checkMedia(game, warnings);
  const ow = checkOpenWorld(game, warnings);
  const builds = checkBuilds(game, warnings);
  report(rel, errors, warnings);
  const steps = game.guides.reduce((n, g) => n + g.steps.length, 0);
  console.log(
    `  ${game.sections.length} sections, ${game.items.length} items, ${game.guides.length} guides${steps ? `, ${steps} walkthrough steps` : ''}`
  );
  if (ow) console.log(ow);
  if (builds) console.log(builds);
}

// Loadouts: weapon builds. Malformed builds (unknown range, two for one
// range, no attachments, an attachment without slot or name) were already
// dropped with an error by js/content.js, and a source url that isn't
// http(s) with a warning. Here: weapons with nothing to show, once the game
// says it has builds (top-level "builds").
function checkBuilds(game, warnings) {
  const groups = game.sections.flatMap((s) => s.groups);
  const withBuilds = groups.filter((g) => g.builds.length);
  const noted = groups.filter((g) => !g.builds.length && g.buildsNote);
  if (!withBuilds.length && !noted.length && !game.builds) return '';
  if (game.layout.type === 'loadouts' && game.builds) {
    // "Weapons" = the groups of every section where at least one group has builds or a note.
    for (const s of game.sections.filter((x) => x.groups.some((g) => g.builds.length || g.buildsNote))) {
      for (const g of s.groups) {
        if (!g.builds.length && !g.buildsNote) warnings.push(`Group "${g.key}": no "builds" and no "buildsNote", so its Builds tab is missing.`);
      }
    }
    if (!game.builds.asOf) warnings.push('"builds" has no "asOf": the Builds tab can\'t say how current the builds are.');
  }
  if (game.builds?.asOf && !game.guideById.has('builds-notes')) warnings.push('No guide "builds-notes": the "Builds as of" line links to nothing.');
  const all = withBuilds.flatMap((g) => g.builds);
  const derived = all.filter((b) => b.derived).length;
  const tiers = groups.filter((g) => g.tier).length;
  return `  builds: ${all.length} builds on ${withBuilds.length} weapons${derived ? ` (${derived} adapted)` : ''}, ${noted.length} with a note only, ${tiers} with a tier`;
}

async function main() {
  if (singleFile) {
    console.log(`Checking ${singleFile}`);
    await checkFile(singleFile, path.basename(singleFile, '.json'));
    console.log(`\nDone: ${errorCount} problem(s), ${warningCount} warning(s).`);
    process.exit(errorCount ? 1 : 0);
  }
  console.log(`Checking ${gamesDir}`);
  let rawIndex;
  try {
    rawIndex = await readJson(path.join(gamesDir, 'index.json'));
  } catch (err) {
    report('games/index.json', [`Can't read: ${err.message}`], []);
    process.exit(1);
  }
  const index = normalizeIndex(rawIndex);
  // Game artwork ("cover", "hero"): https:// links are fine (not fetched
  // here); local pictures must exist.
  for (const g of index.games) {
    for (const field of ['cover', 'hero']) {
      const src = g[field];
      if (!src || /^https:\/\//i.test(src)) continue;
      const rel = src.replace(/^\.?\/+/, '').replace(/^games\//, '');
      if (!(await exists(path.join(gamesDir, decodeURI(rel))))) index.warnings.push(`"${g.id}": ${field} picture not found: games/${rel}`);
    }
  }
  report('games/index.json', index.errors, index.warnings);

  for (const meta of index.games) await checkFile(path.join(gamesDir, `${meta.id}.json`), meta.id);
  console.log(`\nDone: ${errorCount} problem(s), ${warningCount} warning(s).`);
  process.exit(errorCount ? 1 : 0);
}

main();
