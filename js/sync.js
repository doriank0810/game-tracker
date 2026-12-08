// Sync between devices (iPhone, Mac, Windows): after signing in, the whole
// progress document is kept in one row per user on the server
// (public.game_tracker_progress, see supabase/game_tracker_progress.sql) and
// merged game by game: the copy of a game that changed last wins
// (store.mergeRemote). Progress still lives in this browser first, so the app
// works offline and catches up when it is back online.
//
// Talks to Supabase over plain fetch (auth + REST), no library. The key below
// is the project's publishable key: it is meant to be public, and the table
// only lets a signed-in user read and write their own row.
import * as store from './store.js';

// Also used by js/scan.js to reach the picture-reading function.
export const API = 'https://wnobpkuumyvxobeumbya.supabase.co';
export const KEY = 'sb_publishable_yA4Etzs7xfNl34P-mrW6Jg_Jtmi0ACE';
const TABLE = `${API}/rest/v1/game_tracker_progress`;
const SESSION_KEY = 'gameTracker.sync';
const PUSH_DELAY = 1200;
const POLL_MS = 45_000;

/** { access, refresh, exp (ms), id, email, lastSync (ms) } or null */
let session = null;
// 'off' (signed out) | 'idle' | 'syncing' | 'offline' | 'error'
let state = 'off';
let lastError = '';
let busy = false;
let again = false;
let pushTimer = null;
const listeners = new Set();

function readSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return s && typeof s.refresh === 'string' && typeof s.id === 'string' ? s : null;
  } catch {
    return null;
  }
}

function writeSession() {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked: signed in for this visit only */
  }
}

function setState(next, error = '') {
  state = next;
  lastError = error;
  for (const fn of listeners) {
    try {
      fn(status());
    } catch (err) {
      console.error(err);
    }
  }
}

export const status = () => ({ signedIn: !!session, email: session?.email || '', state, error: lastError, lastSync: session?.lastSync || null });

export function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

class HttpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function call(url, { method = 'GET', body, token, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      cache: 'no-store',
      headers: {
        apikey: KEY,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new HttpError(0, 'No connection');
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new HttpError(res.status, json?.error_description || json?.msg || json?.message || `Server error ${res.status}`);
  return json;
}

function takeTokens(t) {
  session = {
    ...(session || {}),
    access: t.access_token,
    refresh: t.refresh_token,
    exp: Date.now() + (Number(t.expires_in) || 3600) * 1000,
    id: t.user?.id || session?.id,
    email: t.user?.email || session?.email || '',
  };
  writeSession();
}

/** A valid access token, refreshed when it is about to run out. */
async function token() {
  if (session.access && session.exp - Date.now() > 60_000) return session.access;
  // Another tab may have refreshed already (a refresh token works once).
  const saved = readSession();
  if (saved && saved.refresh !== session.refresh) {
    session = saved;
    if (session.access && session.exp - Date.now() > 60_000) return session.access;
  }
  try {
    takeTokens(await call(`${API}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', body: { refresh_token: session.refresh } }));
  } catch (err) {
    if (err.code >= 400 && err.code < 500 && err.code !== 429) {
      // The sign-in is no longer valid (signed out elsewhere, password changed).
      session = null;
      writeSession();
      setState('off', 'You were signed out. Sign in again to keep syncing');
      throw new HttpError(401, 'Signed out');
    }
    throw err;
  }
  return session.access;
}

/** Sign in with email and password. Throws an Error with a readable message. */
export async function signIn(email, password) {
  let t;
  try {
    t = await call(`${API}/auth/v1/token?grant_type=password`, { method: 'POST', body: { email: String(email).trim(), password } });
  } catch (err) {
    if (err.code === 0) throw new Error("Couldn't reach the server. Check your connection");
    if (err.code === 400 || err.code === 401) throw new Error('Wrong email or password');
    if (err.code === 429) throw new Error('Too many tries. Wait a minute and try again');
    throw new Error(err.message);
  }
  session = null;
  takeTokens(t);
  setState('idle');
  await syncNow();
}

export function signOut() {
  const s = session;
  session = null;
  writeSession();
  clearTimeout(pushTimer);
  setState('off');
  // Best effort: end the session on the server too.
  if (s?.access) call(`${API}/auth/v1/logout?scope=local`, { method: 'POST', token: s.access }).catch(() => {});
}

/** Pull, merge, push. Safe to call any time; calls made while one runs are folded into one more run. */
export async function syncNow() {
  if (!session) return;
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  clearTimeout(pushTimer);
  setState('syncing');
  try {
    let done = false;
    for (let attempt = 0; attempt < 4 && !done; attempt++) {
      const tk = await token();
      const uid = session.id;
      const rows = await call(`${TABLE}?select=data,rev&user_id=eq.${encodeURIComponent(uid)}`, { token: tk });
      const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
      const { needsPush } = store.mergeRemote(row?.data?.games || {});
      if (!needsPush) {
        done = true;
        break;
      }
      const data = { app: store.APP_ID, schema: store.SCHEMA, games: store.allGames() };
      if (!row) {
        try {
          await call(TABLE, { method: 'POST', token: tk, body: { data }, headers: { Prefer: 'return=minimal' } });
          done = true;
        } catch (err) {
          if (err.code !== 409) throw err; // another device created the row first: merge with it
        }
      } else {
        // Only overwrite the copy just read; if another device wrote in between, go round again.
        const out = await call(`${TABLE}?user_id=eq.${encodeURIComponent(uid)}&rev=eq.${row.rev}`, {
          method: 'PATCH',
          token: tk,
          body: { data, rev: Number(row.rev) + 1, updated_at: new Date().toISOString() },
          headers: { Prefer: 'return=representation' },
        });
        done = Array.isArray(out) && out.length > 0;
      }
    }
    if (!done) throw new HttpError(409, 'Another device kept writing. Will try again');
    if (session) {
      session.lastSync = Date.now();
      writeSession();
      setState('idle');
    }
  } catch (err) {
    if (session) setState(err.code === 0 ? 'offline' : 'error', err.code === 0 ? '' : err.message);
  } finally {
    busy = false;
    if (again) {
      again = false;
      schedule(0);
    }
  }
}

function schedule(ms = PUSH_DELAY) {
  if (!session) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(syncNow, ms);
}

/** Start syncing if this device is signed in. Called once at launch. */
export function init() {
  session = readSession();
  state = session ? 'idle' : 'off';
  // Every change made here goes up shortly after ("sync" events are the merge itself).
  store.onChange((e) => {
    if (e.type === 'change' || e.type === 'import') schedule();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(0);
    else if (pushTimer) {
      // Leaving the app: send what is waiting now rather than later.
      clearTimeout(pushTimer);
      pushTimer = null;
      syncNow();
    }
  });
  window.addEventListener('online', () => schedule(0));
  // Signed in or out in another tab.
  window.addEventListener('storage', (e) => {
    if (e.key !== SESSION_KEY) return;
    const had = !!session;
    session = readSession();
    if (had !== !!session) setState(session ? 'idle' : 'off');
  });
  // Two devices open at once catch up with each other.
  setInterval(() => {
    if (session && document.visibilityState === 'visible' && navigator.onLine !== false) syncNow();
  }, POLL_MS);
  if (session) syncNow();
}
