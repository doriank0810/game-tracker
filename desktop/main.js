// Game Tracker for Windows and Mac: the app in its own window, installed like
// any other program. The app's files ship inside it, so it opens offline from
// the first launch. Game content (games/*.json and its pictures) is read from
// the repository when online, so new guides show up without reinstalling;
// the copy shipped with the app (or the last one fetched) is used offline.
// On Windows the app updates itself from the repository's releases.
const { app, BrowserWindow, shell, Menu } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const WEB = path.join(__dirname, 'web');
// A fixed port: the saved progress belongs to this exact address.
const PORT = 47615;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CONTENT = 'https://raw.githubusercontent.com/doriank0810/game-tracker/main/';
const JSON_WAIT = 4000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
};

let cacheDir = null;
let win = null;

/** A path inside `base`, or null if `rel` tries to leave it. */
function inside(base, rel) {
  const full = path.resolve(base, rel);
  return full === base || full.startsWith(base + path.sep) ? full : null;
}

async function readIf(file) {
  try {
    return file ? await fsp.readFile(file) : null;
  } catch {
    return null;
  }
}

async function fetchContent(rel, ms) {
  const res = await fetch(CONTENT + rel.split('/').map(encodeURIComponent).join('/'), { cache: 'no-store', signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function keep(rel, buf) {
  const file = inside(cacheDir, rel);
  if (!file) return;
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, buf);
  } catch {
    /* disk full or read-only: served from memory this time */
  }
}

/** games/…: the newest JSON when online; pictures from disk first, fetched once when new. */
async function content(rel) {
  const cached = inside(cacheDir, rel);
  const shipped = inside(WEB, rel);
  if (rel.endsWith('.json')) {
    try {
      const buf = await fetchContent(rel, JSON_WAIT);
      keep(rel, buf);
      return buf;
    } catch {
      return (await readIf(cached)) || (await readIf(shipped));
    }
  }
  const local = (await readIf(cached)) || (await readIf(shipped));
  if (local) return local;
  try {
    const buf = await fetchContent(rel, 20_000);
    keep(rel, buf);
    return buf;
  } catch {
    return null;
  }
}

async function serve(req, res) {
  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url, ORIGIN).pathname).replace(/^\/+/, '') || 'index.html';
  } catch {
    rel = '';
  }
  const send = (code, body, type) => {
    res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  };
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !rel || rel.includes('\0')) return send(400, 'Bad request');
  const type = TYPES[path.extname(rel).toLowerCase()] || 'application/octet-stream';
  const buf = rel.startsWith('games/') ? await content(rel) : await readIf(inside(WEB, rel));
  if (!buf) return send(404, 'Not found');
  return send(200, req.method === 'HEAD' ? undefined : buf, type);
}

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      serve(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

// Window size and place, remembered between launches.
const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch {
    /* first launch */
  }
  return { width: 1320, height: 880 };
}
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch {
    /* not worth an error */
  }
}

function createWindow() {
  const s = readWindowState();
  win = new BrowserWindow({
    width: s.width,
    height: s.height,
    x: Number.isFinite(s.x) ? s.x : undefined,
    y: Number.isFinite(s.y) ? s.y : undefined,
    minWidth: 380,
    minHeight: 560,
    title: 'Game Tracker',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', saveWindowState);
  win.on('closed', () => {
    win = null;
  });
  // Links that leave the app (videos on YouTube, sources) open in the browser.
  const external = (url) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(ORIGIN)) shell.openExternal(url);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(`${ORIGIN}/`)) return;
    e.preventDefault();
    external(url);
  });
  win.loadURL(`${ORIGIN}/`);
}

function appMenu() {
  const mac = process.platform === 'darwin';
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
    {
      label: 'Go',
      submenu: [
        { label: 'Back', accelerator: mac ? 'Cmd+[' : 'Alt+Left', click: () => win?.webContents.navigationHistory.goBack() },
        { label: 'Forward', accelerator: mac ? 'Cmd+]' : 'Alt+Right', click: () => win?.webContents.navigationHistory.goForward() },
      ],
    },
    { role: 'windowMenu' },
  ]);
}

function checkForUpdates() {
  // Mac updates need a signed app; there the newest version is a download away.
  if (!app.isPackaged || process.platform !== 'win32') return;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('error', () => {});
    autoUpdater.checkForUpdates().catch(() => {});
  } catch {
    /* the app works without the updater */
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(async () => {
    cacheDir = path.join(app.getPath('userData'), 'content');
    Menu.setApplicationMenu(appMenu());
    await startServer();
    createWindow();
    checkForUpdates();
    app.on('activate', () => {
      if (!win) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
