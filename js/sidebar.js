// Desktop sidebar (Mac and Windows browsers, installed desktop app): the game
// list, search and settings stay on screen at the left, and the open game's
// tabs sit under its name instead of floating at the bottom. On a phone or a
// narrow window the sidebar is hidden (styles.css) and the tab bar goes back
// to the bottom of the screen.
import * as data from './data.js';
import * as store from './store.js';
import { icons } from './icons.js';
import { esc, enc, cssEscape } from './util.js';
import { STATUS_ORDER } from './content.js';
import { effectiveStatus } from './progress.js';

// Same width as the "desktop" media query in styles.css.
const wide = matchMedia('(min-width: 1024px)');
export const isDesktop = () => wide.matches;

let el = null;
let listSig = '';
let route = { name: 'home' };

function ensure() {
  if (el) return el;
  el = document.createElement('aside');
  el.className = 'sidebar';
  el.setAttribute('aria-label', 'Games');
  el.innerHTML = `<div class="side-in">
    <a class="side-brand" href="#/" data-nav="home"><img src="icons/icon-192.png" alt="" width="28" height="28"><span>Game Tracker</span></a>
    <nav class="side-nav" aria-label="App">
      <a class="side-link" href="#/" data-nav="home" data-side="home">${icons.grid}<span>Games</span></a>
      <a class="side-link" href="#/search" data-side="search">${icons.search}<span>Search</span><kbd>/</kbd></a>
    </nav>
    <div class="side-label">Your games</div>
    <nav class="side-games" aria-label="Your games"></nav>
    <nav class="side-nav side-foot" aria-label="Settings">
      <a class="side-link" href="#/settings" data-side="settings">${icons.settings}<span>Settings</span></a>
    </nav>
  </div>`;
  document.body.insertBefore(el, document.body.firstChild);
  return el;
}

function sortedGames(index) {
  const games = index.games.map((meta) => {
    const gp = store.game(meta.id);
    return { meta, status: effectiveStatus(meta.status, gp), last: gp.lastPlayed || 0 };
  });
  games.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || b.last - a.last || a.meta.order - b.meta.order);
  return games;
}

function gameRow({ meta }) {
  const art = meta.cover || meta.hero;
  return `<div class="side-game" data-side-game="${esc(meta.id)}">
    <a class="side-link" href="#/game/${enc(meta.id)}">${
      art ? `<img class="side-cover" src="${esc(data.mediaUrl(art))}" alt="" loading="lazy">` : `<span class="side-cover is-empty" aria-hidden="true"></span>`
    }<span>${esc(meta.title)}</span></a>
    <div class="side-tabs"></div>
  </div>`;
}

/** The tab bar lives under the open game's row on desktop, at the bottom of the screen otherwise. */
function placeTabBar() {
  const bar = document.querySelector('.tabbar');
  if (!bar) return;
  const slot = isDesktop() && route.gameId ? el?.querySelector(`[data-side-game="${cssEscape(route.gameId)}"] .side-tabs`) : null;
  const home = slot || document.body;
  if (bar.parentElement !== home) home.appendChild(bar);
}

function mark() {
  const on = route.name === 'home' ? 'home' : route.name === 'search' ? 'search' : route.name === 'settings' ? 'settings' : '';
  el.querySelectorAll('[data-side]').forEach((a) => {
    const cur = a.dataset.side === on;
    a.classList.toggle('is-on', cur);
    if (cur) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  el.querySelectorAll('[data-side-game]').forEach((row) => {
    const cur = !!route.gameId && row.dataset.sideGame === route.gameId;
    row.classList.toggle('is-on', cur);
    const a = row.querySelector('.side-link');
    if (cur) a.setAttribute('aria-current', 'true');
    else a.removeAttribute('aria-current');
  });
}

async function fill() {
  let index;
  try {
    index = await data.getIndex();
  } catch {
    return;
  }
  const games = sortedGames(index);
  const sig = games.map((g) => `${g.meta.id}|${g.meta.title}|${g.meta.cover || g.meta.hero || ''}`).join('\n');
  if (sig !== listSig) {
    // Keep the tab bar out of the list while it is rebuilt.
    const bar = document.querySelector('.tabbar');
    if (bar && el.contains(bar)) document.body.appendChild(bar);
    listSig = sig;
    el.querySelector('.side-games').innerHTML = games.map(gameRow).join('');
  }
  mark();
  placeTabBar();
}

/** Called after every page render. */
export function update(r) {
  route = r || route;
  ensure();
  mark();
  placeTabBar();
  fill();
}

wide.addEventListener('change', () => {
  if (el) placeTabBar();
});
// A cover that fails to load leaves a plain tile.
document.addEventListener(
  'error',
  (e) => {
    if (e.target?.matches?.('.side-cover')) e.target.classList.add('is-empty');
  },
  true
);
