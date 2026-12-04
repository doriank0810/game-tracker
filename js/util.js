// Small shared helpers. No DOM access here, so tools/validate.mjs can use
// the content modules in Node too.

export const DEFAULT_ACCENT = '#5ad1c0';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escape text for safe use inside HTML text and attribute values. */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

export const enc = (value) => encodeURIComponent(String(value));

/** Lowercase and strip accents, so "Gōenji" matches "goenji". */
export function fold(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function searchTerms(query) {
  return fold(query).split(/\s+/).filter(Boolean);
}

/** True when every search term appears in the (already folded) text. */
export function matchesAll(folded, terms) {
  for (const t of terms) if (!folded.includes(t)) return false;
  return true;
}

export function debounce(fn, ms) {
  let timer = null;
  const run = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
  run.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  return run;
}

export function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many || `${one}s`}`;
}

/** "just now", "12 min ago", "today", "yesterday", "3 days ago", "4 Nov". */
export function relTime(ts, now = Date.now()) {
  if (!ts) return '';
  const diff = now - ts;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (ts >= today.getTime()) return 'today';
  const days = Math.ceil((today.getTime() - ts) / 86_400_000);
  if (days <= 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 14) return 'last week';
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function parseHex(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function luminance([r, g, b]) {
  const f = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/**
 * CSS custom properties for a game's accent colour. Very dark accents are
 * lightened so they stay visible on the dark background.
 */
export function accentStyle(hex) {
  let rgb = parseHex(hex) || parseHex(DEFAULT_ACCENT);
  for (let i = 0; i < 12 && luminance(rgb) < 0.2; i++) {
    rgb = rgb.map((c) => Math.round(c + (255 - c) * 0.16));
  }
  const ink = luminance(rgb) > 0.36 ? '#0a0d13' : '#ffffff';
  const h = `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  return `--accent:${h};--accent-rgb:${rgb.join(',')};--accent-ink:${ink}`;
}

/** "95", "95s", "1m35s", "1h2m3s" → seconds (0 when unreadable). */
export function parseSeconds(value) {
  const t = String(value ?? '').trim();
  if (!t) return 0;
  if (/^\d+(\.\d+)?$/.test(t)) return Math.floor(Number(t));
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(t);
  if (!m) return 0;
  return (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0);
}

/**
 * A YouTube link → { id, start, end } (seconds; end is null unless the link
 * has an `end=` parameter), or null when it isn't a YouTube video link.
 * Accepts youtube.com/watch?v=, youtu.be/, /embed/, /shorts/ and t= / start=.
 */
export function parseYouTube(url) {
  let u;
  try {
    u = new URL(String(url ?? '').trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else id = (/^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(u.pathname) || [])[1] || null;
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  const hashT = /(?:^|[#&])t=([^&]+)/.exec(u.hash)?.[1];
  const start = parseSeconds(u.searchParams.get('t') || u.searchParams.get('start') || hashT || '');
  const endRaw = u.searchParams.get('end');
  const end = endRaw ? parseSeconds(endRaw) : 0;
  return { id, start, end: end > start ? end : null };
}

/** 65 → "1:05", 3725 → "1:02:05". */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// Story missions (layout "openworld") ----------------------------------------
// Game files never hold story mission names, only these hashes, so the app
// can never show one. tools/hash-missions.mjs makes them from a private list.

/** "The Long Night" → "thelongnight": lowercase, no accents, "&" → "and", only a-z0-9. */
export function normalizeMissionName(value) {
  return fold(value)
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');
}

/** cyrb53 (seed 0): a fast 53-bit string hash. */
export function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A story mission name → its hash as written in game files (base 36). */
export function missionHash(title) {
  return cyrb53(normalizeMissionName(title)).toString(36);
}

/** The name without a leading "The", "A" or "An" (so small typing differences still match). */
export function withoutArticle(title) {
  return String(title ?? '').trim().replace(/^(?:the|a|an)\s+/i, '');
}

export function cssEscape(value) {
  if (globalThis.CSS && typeof CSS.escape === 'function') return CSS.escape(String(value));
  return String(value).replace(/["\\]/g, '\\$&');
}
