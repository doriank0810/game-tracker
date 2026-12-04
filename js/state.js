// In-memory UI state for this visit (open groups, filters, search text...).
// Not saved: it only makes going back and forth between pages feel stable.

export const openItems = new Set();
const games = new Map();

export const okey = (gameId, itemId) => `${gameId}\u0000${itemId}`;

export function gameUI(gameId) {
  let s = games.get(gameId);
  if (!s) {
    s = {
      filter: 'all',
      query: '',
      resultLimit: 0,
      openGroups: new Set(),
      closedSections: new Set(),
      listInited: false,
      autoOpened: false,
      sessionDone: [],
      guideQuery: '',
      groupQuery: '',
      openCards: new Set(), // disclosure cards opened on a page
      groupFilter: 'all', // picker chip: "all", "starred" or a class
      ladderView: null, // picture group page: "builds", "now" (Do now) or "all"; null = not picked yet
      buildRange: null, // Builds tab: the last range picked ("short", "medium", "long"), kept across weapons
      playFocus: null, // open world Play tab: null ("For you") or an activity id
      playShown: 6, // open world Play tab: how many suggestions are shown
    };
    games.set(gameId, s);
  }
  return s;
}

export function resetGameUI(gameId) {
  games.delete(gameId);
  for (const k of [...openItems]) if (k.startsWith(`${gameId}\u0000`)) openItems.delete(k);
}

export function resetAllUI() {
  games.clear();
  openItems.clear();
}
