#!/usr/bin/env node
// Turns a private list of story missions into the "missions" array of an
// open-world game file. Game files never hold mission names, only these
// hashes, so the app can never show one (see games/README.md, "openworld").
//
//   node tools/hash-missions.mjs missions.txt
//
// The list (keep it out of the repo), one mission per line, in story order:
//   The Long Night | Long Night Part 1  @12.5
//   Title | alias | alias  @pct
// "|" separates other names the game may show for the same mission; "@12.5"
// is the story % once it's done (optional: missing ones are worked out from
// their neighbours). "#" starts a comment line; blank lines are ignored.
// A title starting with "The", "A" or "An" also gets the name without it.
//
// Prints   "missions": [ ... ]   to paste into the game file. Names are never
// printed, so the output can be shared.
import { readFileSync } from 'node:fs';
import { missionHash, normalizeMissionName, withoutArticle } from '../js/util.js';

const file = process.argv[2];
if (!file || file === '-h' || file === '--help') {
  console.error('Usage: node tools/hash-missions.mjs <missions.txt>\nLines: "Title | alias | alias  @12.5"; "#" comments.');
  process.exit(file ? 0 : 1);
}

let src;
try {
  src = readFileSync(file, 'utf8');
} catch (e) {
  console.error(`Can't read ${file}: ${e.message}`);
  process.exit(1);
}

const missions = [];
const problems = [];
const seen = new Map(); // hash → line number
src.split(/\r?\n/).forEach((raw, i) => {
  const lineNo = i + 1;
  let line = raw.trim();
  if (!line || line.startsWith('#')) return;
  let pct = null;
  const m = /\s*@\s*(\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(line);
  if (m) {
    pct = Number(m[1].replace(',', '.'));
    line = line.slice(0, m.index).trim();
    if (!(pct >= 0 && pct <= 100)) {
      problems.push(`line ${lineNo}: the % must be from 0 to 100`);
      pct = null;
    }
  }
  const names = line
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!names.length) {
    problems.push(`line ${lineNo}: no name`);
    return;
  }
  const short = withoutArticle(names[0]);
  if (short && short !== names[0]) names.push(short);
  const hashes = [];
  for (const name of names) {
    if (!normalizeMissionName(name)) {
      problems.push(`line ${lineNo}: a name has no letters or digits`);
      continue;
    }
    const h = missionHash(name);
    if (hashes.includes(h)) continue; // aliases that only differ in spaces or case
    if (seen.has(h)) {
      problems.push(`line ${lineNo}: a name is the same as one on line ${seen.get(h)}`);
      continue;
    }
    seen.set(h, lineNo);
    hashes.push(h);
  }
  if (!hashes.length) return;
  const out = { h: hashes.length === 1 ? hashes[0] : hashes };
  if (pct != null) out.pct = pct;
  missions.push(out);
});

let last = -1;
missions.forEach((ms, i) => {
  if (ms.pct == null) return;
  if (ms.pct <= last) problems.push(`mission ${i + 1}: its % is not higher than the one before`);
  last = ms.pct;
});

console.log(`"missions": [\n${missions.map((ms) => `  ${JSON.stringify(ms)}`).join(',\n')}\n]`);
console.error(`${missions.length} missions${problems.length ? `, ${problems.length} problem(s):\n  ${problems.join('\n  ')}` : ''}`);
process.exit(problems.length ? 2 : 0);
