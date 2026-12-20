const { app, BrowserWindow, ipcMain, safeStorage, Tray, Menu, Notification, shell, nativeImage, net, session, dialog, protocol, nativeTheme } = require('electron');
// Certificate checks can't be turned off for Node's fetch from outside the app.
delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { createStore } = require('./store');
const netx = require('./net');
const Calc = require('./calc');
const wallets = require('./sources/crypto');
const prices = require('./sources/prices');
const schwab = require('./sources/schwab');
const plaid = require('./sources/plaid');
const updates = require('./updates');
const { carryForward } = require('./carry');

// Demo and screenshot modes exist only when running from source, never in the installed app,
// so nobody can switch an installed copy into a mode that stores keys unencrypted.
const DEMO = process.env.AMM_DEMO === '1' && !app.isPackaged;
const SMOKE = process.argv.includes('--smoke-test');
const demo = DEMO ? require('./demo') : null; // not shipped in the installer
const HIDDEN_START = process.argv.includes('--hidden');
app.setAppUserModelId('com.allmymoney.app');

if (!app.requestSingleInstanceLock()) { app.quit(); }

let store, data, win, tray, quitting = false;
const status = {};            // sourceId -> { busy, err, warn, needsLogin, at }
let px = { px: {}, ch: {}, liq: {}, at: 0, err: '' };
// What decides which tokens count: hidden tickers, tokens the user chose to include, and CoinGecko's liquidity.
const view = () => ({ hidden: data.prefs.hidden || [], include: data.prefs.include || [], liq: px.liq, px: px.px });
let lastNotify = {};

// Electron's net.fetch can't hand back a redirect (with redirect: 'manual' it just fails), so net.js would never
// see where a redirect goes. For 'manual', use net.request, stop at the redirect and return it as a response
// with its Location header; net.js then checks that address against its list before going on.
function electronFetch(u, o = {}) {
  if (o.redirect !== 'manual') return net.fetch(u, o);
  return new Promise((resolve, reject) => {
    const r = net.request({ url: u, method: o.method || 'GET', redirect: 'manual', useSessionCookies: false, credentials: 'omit' });
    for (const [k, v] of Object.entries(o.headers || {})) r.setHeader(k, v);
    const abort = () => { r.abort(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    if (o.signal) { if (o.signal.aborted) return abort(); o.signal.addEventListener('abort', abort, { once: true }); }
    r.on('redirect', (status, _m, to) => { r.abort(); resolve(new Response(null, { status, headers: { location: to } })); });
    r.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers || {})) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        const body = [204, 304].includes(res.statusCode) ? null : Buffer.concat(chunks);
        resolve(new Response(body, { status: res.statusCode, headers }));
      });
      res.on('error', reject);
    });
    r.on('error', reject);
    if (o.body != null) r.write(o.body);
    r.end();
  });
}

/* ---------- storage ---------- */
function crypt() {
  return {
    available: () => DEMO || safeStorage.isEncryptionAvailable(),
    encrypt: (s) => DEMO ? Buffer.from(s) : safeStorage.encryptString(s),
    decrypt: (b) => DEMO ? b.toString() : safeStorage.decryptString(b)
  };
}
const save = () => { if (!DEMO) store.save(data); };
const secret = (k) => store.getSecret(k);
function json(k) { try { const v = secret(k); return v ? JSON.parse(v) : null; } catch { return null; } }

function keys() {
  return {
    schwab: { appKey: secret('schwab.appKey'), appSecret: secret('schwab.appSecret'), callback: data.settings.schwabCallback || schwab.DEFAULT_CALLBACK },
    plaid: { clientId: secret('plaid.clientId'), secret: secret('plaid.secret'), env: data.settings.plaidEnv || 'production' },
    alchemy: secret('alchemy.key'),
    cg: secret('coingecko.key'),
    solRpc: secret('solana.rpc')
  };
}

/* ---------- state sent to the window ---------- */
function publicState() {
  const k = keys();
  return {
    demo: DEMO,
    sources: data.sources,
    snaps: data.snaps,
    risk: DEMO ? data.risk || null : null, // computed risk numbers; only demo data has them so far
    prefs: data.prefs,
    backfill: data.backfill,
    hist: Object.fromEntries(Object.entries(data.hist || {}).map(([id, h]) => [id, h.prices])),
    status,
    prices: px,
    setup: {
      schwabKeys: DEMO || !!(k.schwab.appKey && k.schwab.appSecret),
      schwabCallback: k.schwab.callback,
      plaidKeys: DEMO || !!(k.plaid.clientId && k.plaid.secret),
      plaidEnv: k.plaid.env,
      alchemy: !!k.alchemy, coingecko: !!k.cg, solanaRpc: !!k.solRpc
    },
    version: app.getVersion(),
    update: updates.state()
  };
}
let pushTimer = null;
function push() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.send('state', publicState()); updateTray(); }, 60);
}
const setStatus = (id, s) => { status[id] = { ...(status[id] || {}), ...s }; push(); };

/* ---------- merging fresh account data with the user's own choices ---------- */
function mergeAccounts(src, fresh) {
  const old = Object.fromEntries((src.accounts || []).map((a) => [a.id, a]));
  src.accounts = fresh.map((a) => {
    const o = old[a.id] || {};
    return { ...a, cat: o.cat || a.guessCat || 'invest', excluded: !!o.excluded, customName: o.customName || '', name: o.customName || a.name };
  });
}

/* ---------- syncing ---------- */
async function syncWallet(src) {
  const k = keys();
  const r = await wallets.readWallet(src, { alchemyKey: k.alchemy, solanaRpc: k.solRpc });
  // Polymarket's proxy wallet for this address, once found (it never changes). Kept with the wallet.
  if (r.polyProxy && /^0x[0-9a-f]{40}$/.test(r.polyProxy)) src.polyProxy = r.polyProxy;
  const prev = (src.accounts && src.accounts[0] && src.accounts[0].holdings) || [];
  const { holdings, carried, unknown } = carryForward(prev, r.holdings, r.failed || [], src.syncedAt || null, !!src.fullReadAt);
  mergeAccounts(src, [{ id: src.id + ':w', name: src.name, guessCat: 'crypto', fromHoldings: true, holdings }]);
  src.accounts[0].fromHoldings = true;
  if (!(r.failed || []).length) src.fullReadAt = Date.now();
  // A part that couldn't be read keeps its last value, marked stale. If there is no last value and the wallet has
  // never been read in full, the total is incomplete, so no history is written until it is (see snapshot()).
  return {
    warn: (r.warn || []).filter((w) => !/^Hyperliquid\u2019s own total/.test(w)).length ? 'Not read: ' + r.warn.filter((w) => !/^Hyperliquid\u2019s own total/.test(w)).map((w) => (r.why && r.why[w] ? w + ' (' + r.why[w] + ')' : w)).join(', ') : '',
    status: {
      stale: carried.length ? { names: [...new Set(carried.map((h) => h.name || h.sym))].slice(0, 6), at: Math.min(...carried.map((h) => h.staleAt || Date.now())) } : null,
      partial: unknown,
      mismatch: (r.warn || []).find((w) => /^Hyperliquid\u2019s own total/.test(w)) || ''
    }
  };
}

async function syncSchwab(src) {
  const k = keys().schwab;
  if (!k.appKey || !k.appSecret) { const e = new Error('Add your Schwab app key and secret in Settings.'); e.needsLogin = true; throw e; }
  const tokens = json('schwab.tokens');
  const token = await schwab.accessToken(k, tokens, (t) => store.setSecret('schwab.tokens', JSON.stringify(t)));
  mergeAccounts(src, await schwab.fetchAccounts(token));
  const t2 = json('schwab.tokens');
  src.signInDue = t2 && t2.refresh_expires_at ? t2.refresh_expires_at : null;
  return '';
}

async function syncPlaid(src) {
  const k = keys().plaid;
  const token = secret('plaid.item.' + src.itemId);
  if (!token) { const e = new Error('Reconnect this account.'); e.needsLogin = true; throw e; }
  const r = await plaid.fetchAccounts(k, token, src.plaidKind);
  mergeAccounts(src, r.accounts);
  if (!src.institution && r.institutionId) src.institution = await plaid.institutionName(k, r.institutionId);
  // One-time look back over past transactions, to estimate earlier bank balances.
  if (src.plaidKind === 'bank' && !src.backfilled) {
    try {
      const tx = await plaid.transactionHistory(k, token);
      if (tx) {
        const today = Calc.day(new Date());
        for (const a of src.accounts) if (a.cat === 'cash') data.backfill[a.id] = plaid.balanceHistory(a.value, tx.filter((t) => t.account === a.id), today);
        src.backfilled = Date.now();
      }
    } catch { /* history is a bonus; try again next time */ }
  }
  return '';
}

const SYNCERS = { wallet: syncWallet, schwab: syncSchwab, plaid: syncPlaid };
const EVERY = { wallet: 20 * 60e3, schwab: 30 * 60e3, plaid: 4 * 3600e3 };

async function syncSource(src, force) {
  const fn = SYNCERS[src.kind];
  if (!fn || (status[src.id] && status[src.id].busy)) return;
  if (DEMO) { setStatus(src.id, { busy: false, err: '', at: Date.now() }); return; }
  setStatus(src.id, { busy: true });
  try {
    const res = await fn(src, force);
    const warn = typeof res === 'string' ? res : (res && res.warn) || '';
    src.syncedAt = Date.now();
    setStatus(src.id, { busy: false, err: '', warn, needsLogin: false, at: src.syncedAt, stale: null, partial: false, mismatch: '', ...((res && res.status) || {}) });
  } catch (e) {
    setStatus(src.id, { busy: false, err: e.message || String(e), needsLogin: !!e.needsLogin });
    if (e.needsLogin) notifyOnce(src.id, src.kind === 'schwab' ? 'Schwab needs you to sign in again' : `${src.name} needs you to reconnect`, 'Open All My Money and press Sign in. Your balances stay as they were until then.');
  }
  save();
  push();
}

async function syncPrices() {
  if (DEMO) return;
  const ids = new Set(['bitcoin', 'ethereum', 'solana', 'hyperliquid', 'zcash']);
  for (const s of data.sources) for (const a of s.accounts || []) for (const h of a.holdings || []) if (h.cg) ids.add(h.cg);
  try {
    const r = await prices.spot([...ids], keys().cg);
    px = { px: { ...px.px, ...r.px }, ch: { ...px.ch, ...r.ch }, liq: { ...px.liq, ...(r.liq || {}) }, at: Date.now(), err: '' };
    data.lastPrices = { px: px.px, ch: px.ch, liq: px.liq, at: px.at }; // used at the next start until CoinGecko answers
    save();
  } catch (e) {
    px.err = e.status === 429 ? 'CoinGecko is limiting requests right now; prices will update shortly.' : "Couldn't reach CoinGecko for live prices (" + netx.reason(e) + ').';
  }
  push();
}

async function syncHistory() {
  if (DEMO) return;
  data.hist = data.hist || {};
  const ids = new Set();
  for (const s of data.sources) for (const a of s.accounts || []) for (const h of a.holdings || []) if (h.cg && !Calc.STABLE[h.cg]) ids.add(h.cg);
  const k = keys().cg;
  for (const id of [...ids].slice(0, 12)) {
    const h = data.hist[id];
    if (h && Date.now() - h.at < 12 * 3600e3) continue;
    try { data.hist[id] = { at: Date.now(), prices: await prices.history(id, k) }; } catch { /* keep the old copy */ }
    await new Promise((r) => setTimeout(r, k ? 300 : 2500)); // stay inside the free rate limit
  }
  save();
  push();
}

function snapshot() {
  if (!data.sources.length || Object.values(status).some((s) => s.busy)) return;
  // Never write history from an incomplete total: a part with no known value would read as a drop.
  if (data.sources.some((s) => status[s.id] && status[s.id].partial)) return;
  const hasCrypto = data.sources.some((s) => s.kind === 'wallet');
  if (hasCrypto && !px.at) return;
  const t = Calc.totals(data.sources, px.px, view());
  data.snaps[Calc.day(new Date())] = { t: Date.now(), total: Math.round(t.total * 100) / 100, by: t.by };
  save();
  push();
}

let ticking = false;
async function tick(force) {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    if (force || !px.at || now - px.at > (win && win.isVisible() ? 5 : 20) * 60e3) await syncPrices();
    await Promise.all(data.sources.map((s) => {
      const due = EVERY[s.kind];
      const st = status[s.id] || {};
      const last = Math.max(s.syncedAt || 0, st.failedAt || 0);
      if (!due) return null;
      if (st.needsLogin && !force) return null;
      if (force || now - last > due) return syncSource(s, force).then(() => { if (status[s.id] && status[s.id].err) status[s.id].failedAt = Date.now(); });
      return null;
    }));
    snapshot();
    syncHistory().catch(() => {});
  } finally { ticking = false; }
}

/* ---------- sign-in windows ---------- */
// Opens a provider's page and waits until it sends the browser to our callback address, which we catch without loading it.
// Sign-in windows use a session kept in memory only, wiped when the window finishes, so no bank or broker cookie
// stays on disk. hosts, if given, limits where the window may go (the callback is always caught first).
function authWindow({ url, callback, partition, title, hosts }) {
  return new Promise((resolve) => {
    const cb = new URL(callback);
    const ses = session.fromPartition(partition); // no "persist:" prefix: memory only
    const wp = { partition, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false };
    const w = new BrowserWindow({ width: 520, height: 760, title, parent: win || undefined, modal: false, autoHideMenuBar: true, webPreferences: wp });
    let done = false;
    const finish = (val) => {
      if (done) return; done = true;
      ses.webRequest.onBeforeRequest(null);
      ses.clearStorageData().catch(() => {}); ses.clearCache().catch(() => {});
      resolve(val);
      if (!w.isDestroyed()) w.close();
    };
    const isCb = (u) => { try { const x = new URL(u); return x.hostname === cb.hostname && (x.port || '443') === (cb.port || '443') && x.protocol === 'https:'; } catch { return false; } };
    const okHost = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && (!hosts || hosts.test(x.hostname)); } catch { return false; } };
    ses.webRequest.onBeforeRequest({ urls: ['*://127.0.0.1/*', '*://localhost/*'] }, (d, next) => { if (isCb(d.url)) { next({ cancel: true }); finish(d.url); } else next({}); });
    const nav = (e, u) => { if (isCb(u)) { e.preventDefault(); finish(u); } else if (!okHost(u)) e.preventDefault(); };
    w.webContents.on('will-redirect', nav);
    w.webContents.on('will-navigate', nav);
    w.webContents.setWindowOpenHandler(({ url: u }) => {
      if (!okHost(u)) return { action: 'deny' };
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 760, autoHideMenuBar: true, webPreferences: wp } };
    });
    w.on('closed', () => finish(null));
    w.loadURL(url);
  });
}

// Earlier versions kept sign-in cookies on disk. Remove them once.
function removeOldSignInData() {
  for (const p of ['schwab', 'plaid']) {
    try { fs.rmSync(path.join(app.getPath('userData'), 'Partitions', p), { recursive: true, force: true }); } catch { /* not there */ }
  }
}

let schwabState = null; // the random value of the sign-in in progress, kept in memory only
async function schwabSignIn() {
  const k = keys().schwab;
  if (!k.appKey || !k.appSecret) throw new Error('Add your Schwab app key and secret first.');
  schwabState = crypto.randomBytes(16).toString('hex');
  const back = await authWindow({ url: schwab.authUrl(k.appKey, k.callback, schwabState), callback: k.callback, partition: 'schwab-auth', title: 'Sign in to Schwab', hosts: /(^|\.)(schwab\.com|schwabapi\.com)$/ });
  if (!back) return { ok: false, msg: 'Sign-in window closed before finishing.' };
  return finishSchwab(k, schwab.codeFrom(back, schwabState));
}

// Fallback for when Schwab's page won't work inside the app window: sign in with the normal web browser,
// then paste the address the browser lands on (https://127.0.0.1:8182/?code=...). The code never leaves this PC.
function schwabBrowser() {
  if (DEMO) return { ok: true };
  const k = keys().schwab;
  if (!k.appKey || !k.appSecret) throw new Error('Add your Schwab app key and secret first.');
  schwabState = crypto.randomBytes(16).toString('hex');
  shell.openExternal(schwab.authUrl(k.appKey, k.callback, schwabState));
  return { ok: true };
}
async function schwabPaste(pasted) {
  const k = keys().schwab;
  if (!k.appKey || !k.appSecret) throw new Error('Add your Schwab app key and secret first.');
  const u = String(pasted || '').trim();
  let host = '';
  try { host = new URL(u).hostname; } catch { /* checked below */ }
  if (host !== new URL(k.callback).hostname) throw new Error('Paste the whole address from the browser bar. It starts with ' + k.callback);
  return finishSchwab(k, schwab.codeFrom(u, schwabState));
}

async function finishSchwab(k, code) {
  const tokens = await schwab.exchangeCode(k, code);
  store.setSecret('schwab.tokens', JSON.stringify(tokens));
  let src = data.sources.find((s) => s.kind === 'schwab');
  if (!src) { src = { id: 'schwab', kind: 'schwab', name: 'Schwab', accounts: [], created: Date.now() }; data.sources.push(src); }
  src.signInDue = tokens.refresh_expires_at;
  status[src.id] = { ...(status[src.id] || {}), needsLogin: false, err: '' };
  save();
  await syncSource(src, true);
  snapshot();
  return { ok: true };
}

async function plaidConnect(kind, reconnectId) {
  const k = keys().plaid;
  if (!k.clientId || !k.secret) throw new Error('Add your Plaid client ID and secret first.');
  data.settings.plaidUser = data.settings.plaidUser || 'amm-' + crypto.randomBytes(8).toString('hex');
  const existing = reconnectId ? data.sources.find((s) => s.id === reconnectId) : null;
  const accessToken = existing ? secret('plaid.item.' + existing.itemId) : undefined;
  const link = await plaid.createLink(k, { kind, userId: data.settings.plaidUser, accessToken });
  const back = await authWindow({ url: link.url, callback: plaid.DONE_URL, partition: 'plaid-auth', title: 'Connect with Plaid' });
  if (existing) {
    status[existing.id] = { ...(status[existing.id] || {}), needsLogin: false, err: '' };
    await syncSource(existing, true);
    return { ok: true };
  }
  const r = await plaid.linkResult(k, link.linkToken, { tries: back ? 20 : 4 });
  if (!r.items.length) return { ok: false, msg: r.cancelled || !back ? 'Nothing was connected.' : "Plaid didn't confirm the connection. Try again." };
  for (const it of r.items) {
    const ex = await plaid.exchange(k, it.publicToken);
    store.setSecret('plaid.item.' + ex.itemId, ex.accessToken);
    const name = (it.institution && it.institution.name) || (kind === 'invest' ? 'Brokerage' : 'Bank');
    const src = { id: 'p' + ex.itemId.slice(-10), kind: 'plaid', plaidKind: kind, itemId: ex.itemId, name, institution: it.institution && it.institution.name, accounts: [], created: Date.now() };
    data.sources.push(src);
    save();
    await syncSource(src, true);
  }
  snapshot();
  return { ok: true };
}

/* ---------- notifications, tray, window ---------- */
function notifyOnce(key, title, body) {
  if (lastNotify[key] && Date.now() - lastNotify[key] < 12 * 3600e3) return;
  lastNotify[key] = Date.now();
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  n.on('click', showWindow);
  n.show();
}

const asset = (f) => path.join(__dirname, 'assets', f);
function updateTray() {
  if (!tray) return;
  const t = Calc.totals(data.sources, px.px, view());
  const fmt = '$' + Math.round(t.total).toLocaleString('en-US');
  tray.setToolTip(data.sources.length ? 'All My Money: ' + fmt : 'All My Money');
}
function createTray() {
  if (!tray) tray = new Tray(nativeImage.createFromPath(asset(process.platform === 'win32' ? 'tray.ico' : 'tray.png')));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open All My Money', click: showWindow },
    { label: 'Sync now', click: () => tick(true) },
    { type: 'separator' },
    ...updates.trayItems(),
    { label: 'Version ' + app.getVersion(), enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
  if (!tray.__wired) { tray.on('click', showWindow); tray.__wired = true; }
  updateTray();
}
function showWindow() {
  if (!win || win.isDestroyed()) createWindow(true);
  else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
}
// The window's own page is served from app://bundle/, not file://. The file-protocol fuse stays off, so file://
// pages get no extra powers (and can't read inside app.asar). Only these four files can be served, read from the
// signed app.asar; any other address gets a 404.
const APP_ORIGIN = 'app://bundle';
const APP_FILES = {
  '/renderer/index.html': ['renderer/index.html', 'text/html; charset=utf-8'],
  '/renderer/style.css': ['renderer/style.css', 'text/css; charset=utf-8'],
  '/renderer/app.js': ['renderer/app.js', 'text/javascript; charset=utf-8'],
  '/calc.js': ['calc.js', 'text/javascript; charset=utf-8']
};
function serveApp(req) {
  let u;
  try { u = new URL(req.url); } catch { return new Response('', { status: 400 }); }
  const f = u.protocol === 'app:' && u.host === 'bundle' && req.method === 'GET' && Object.prototype.hasOwnProperty.call(APP_FILES, u.pathname) ? APP_FILES[u.pathname] : null;
  if (!f) return new Response('', { status: 404 });
  return new Response(fs.readFileSync(path.join(__dirname, f[0])), { headers: { 'content-type': f[1], 'x-content-type-options': 'nosniff' } });
}
function isAppPage(url) { try { const x = new URL(url); return x.protocol === 'app:' && x.host === 'bundle' && x.pathname === '/renderer/index.html'; } catch { return false; } }

function createWindow(show) {
  nativeTheme.themeSource = ['system', 'light', 'dark'].includes(data.prefs.theme) ? data.prefs.theme : 'system';
  win = new BrowserWindow({
    width: 1280, height: 880, minWidth: 1100, minHeight: 720, show: false, title: 'All My Money', backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e1014' : '#f4f5f7',
    icon: asset('icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, partition: 'app-window' }
  });
  // The window itself never goes online: every request it makes, other than its own files, is cancelled.
  // (All data comes from the main process through the allowlist in net.js.)
  const ses = win.webContents.session;
  if (!ses.protocol.isProtocolHandled('app')) ses.protocol.handle('app', serveApp);
  ses.webRequest.onBeforeRequest((d, next) => next({ cancel: !(d.url.startsWith(APP_ORIGIN + '/') || /^(devtools|chrome-extension):/.test(d.url)) }));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadURL(APP_ORIGIN + '/renderer/index.html');
  win.once('ready-to-show', () => { if (show) win.show(); });
  win.on('show', () => tick(false));
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

/* ---------- requests from the window ---------- */
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const HELP = {
  schwab: 'https://developer.schwab.com/',
  plaid: 'https://dashboard.plaid.com/signup',
  plaidKeys: 'https://dashboard.plaid.com/developers/keys',
  alchemy: 'https://dashboard.alchemy.com/',
  coingecko: 'https://www.coingecko.com/en/api/pricing'
};
const findSrc = (id) => data.sources.find((s) => s.id === id);

function handle(name, fn) {
  ipcMain.handle(name, async (e, arg) => {
    if (!win || e.sender !== win.webContents) throw new Error('Not allowed');
    // Only the app's own page, in its top frame, may ask for anything.
    const f = e.senderFrame;
    if (!f || f !== win.webContents.mainFrame || !isAppPage(f.url)) throw new Error('Not allowed');
    try { return await fn(arg || {}); } catch (err) { return { ok: false, msg: err.message || String(err) }; }
  });
}

function registerIpc() {
  handle('state:get', () => publicState());
  handle('wallet:add', async ({ addr, chain, name, qty }) => {
    addr = str(addr, 120);
    const det = Calc.detect(addr);
    chain = ['evm', 'solana', 'bitcoin', 'zcash', 'zcash-shielded'].includes(chain) ? chain : det.chain;
    if (!chain) return { ok: false, msg: det.msg || 'Paste a wallet address.' };
    if (data.sources.some((s) => s.kind === 'wallet' && s.addr.toLowerCase() === addr.toLowerCase())) return { ok: false, msg: 'This wallet is already added.' };
    const src = { id: 'w' + crypto.randomBytes(5).toString('hex'), kind: 'wallet', chain, addr, name: str(name, 60) || ({ evm: 'Ethereum wallet', solana: 'Solana wallet', bitcoin: 'Bitcoin wallet', zcash: 'Zcash wallet', 'zcash-shielded': 'Zcash wallet' })[chain], qty: Number(qty) || 0, accounts: [], created: Date.now() };
    data.sources.push(src);
    save(); push();
    syncSource(src, true).then(() => syncPrices()).then(snapshot);
    return { ok: true, id: src.id };
  });
  handle('manual:add', ({ name, cat, value }) => {
    const v = Number(value);
    if (!Number.isFinite(v)) return { ok: false, msg: 'Type the balance as a number.' };
    const c = Calc.CATS[cat] ? cat : 'invest';
    const id = 'm' + crypto.randomBytes(5).toString('hex');
    data.sources.push({ id, kind: 'manual', name: str(name, 60) || 'Other', accounts: [{ id: id + ':a', name: str(name, 60) || 'Other', cat: c, value: v, holdings: [], updatedAt: Date.now() }], created: Date.now() });
    save(); snapshot(); push();
    return { ok: true };
  });
  handle('source:update', ({ id, name, value, qty }) => {
    const s = findSrc(id); if (!s) return { ok: false, msg: 'Not found.' };
    if (name != null && str(name, 60)) { s.name = str(name, 60); if (s.kind === 'manual' || s.kind === 'wallet') for (const a of s.accounts) if (!a.customName) a.name = s.name; }
    if (s.kind === 'manual' && value != null) { const v = Number(value); if (!Number.isFinite(v)) return { ok: false, msg: 'Type the balance as a number.' }; s.accounts[0].value = v; s.accounts[0].updatedAt = Date.now(); }
    if (s.kind === 'wallet' && s.chain === 'zcash-shielded' && qty != null) { s.qty = Number(qty) || 0; syncSource(s, true); }
    save(); snapshot(); push();
    return { ok: true };
  });
  handle('source:remove', async ({ id }) => {
    const s = findSrc(id); if (!s) return { ok: false, msg: 'Not found.' };
    if (s.kind === 'plaid') { const t = secret('plaid.item.' + s.itemId); if (t) await plaid.removeItem(keys().plaid, t); store.setSecret('plaid.item.' + s.itemId, null); for (const a of s.accounts) delete data.backfill[a.id]; }
    if (s.kind === 'schwab') store.setSecret('schwab.tokens', null);
    data.sources = data.sources.filter((x) => x.id !== id);
    delete status[id];
    save(); push();
    return { ok: true };
  });
  handle('source:sync', async ({ id }) => { const s = findSrc(id); if (s) { await syncSource(s, true); await syncPrices(); snapshot(); } return { ok: true }; });
  handle('sync:all', async () => { await tick(true); return { ok: true }; });
  handle('account:update', ({ sourceId, accountId, cat, excluded, name }) => {
    const s = findSrc(sourceId); const a = s && (s.accounts || []).find((x) => x.id === accountId);
    if (!a) return { ok: false, msg: 'Not found.' };
    if (cat && Calc.CATS[cat]) a.cat = cat;
    if (typeof excluded === 'boolean') a.excluded = excluded;
    if (name != null) { a.customName = str(name, 60); a.name = a.customName || a.name; }
    save(); snapshot(); push();
    return { ok: true };
  });
  handle('keys:set', ({ kind, values }) => {
    const v = values || {};
    if (kind === 'schwab') {
      if (!str(v.appKey) || !str(v.appSecret)) return { ok: false, msg: 'Paste both the App Key and the Secret.' };
      store.setSecret('schwab.appKey', str(v.appKey)); store.setSecret('schwab.appSecret', str(v.appSecret));
      const cb = str(v.callback) || schwab.DEFAULT_CALLBACK;
      if (!/^https:\/\/127\.0\.0\.1(:\d+)?\/?[^\s]*$/.test(cb)) return { ok: false, msg: 'The callback address should start with https://127.0.0.1 and match the one in your Schwab app.' };
      data.settings.schwabCallback = cb;
    } else if (kind === 'plaid') {
      if (!str(v.clientId) || !str(v.secret)) return { ok: false, msg: 'Paste both the client ID and the secret.' };
      store.setSecret('plaid.clientId', str(v.clientId)); store.setSecret('plaid.secret', str(v.secret));
      data.settings.plaidEnv = v.env === 'sandbox' ? 'sandbox' : 'production';
    } else if (kind === 'alchemy') store.setSecret('alchemy.key', str(v.key) || null);
    else if (kind === 'coingecko') store.setSecret('coingecko.key', str(v.key) || null);
    else if (kind === 'solana') {
      const u = str(v.url, 300);
      try { netx.allowSolanaRpc(u || null); } catch (e) { return { ok: false, msg: e.message }; }
      store.setSecret('solana.rpc', u || null);
    } else return { ok: false, msg: 'Unknown setting.' };
    save(); push();
    if (kind !== 'schwab' && kind !== 'plaid') tick(true);
    return { ok: true };
  });
  handle('schwab:signin', () => schwabSignIn());
  handle('schwab:browser', () => schwabBrowser());
  handle('schwab:paste', ({ url } = {}) => schwabPaste(url));
  handle('plaid:link', ({ kind }) => plaidConnect(kind === 'invest' ? 'invest' : 'bank'));
  handle('plaid:reconnect', ({ id }) => plaidConnect(null, id));
  handle('prefs:set', ({ key, value }) => {
    if (key === 'hide' || key === 'show') {
      const sym = str(value, 30).toUpperCase(); const h = new Set(data.prefs.hidden);
      if (key === 'hide') h.add(sym); else h.delete(sym);
      data.prefs.hidden = [...h];
    } else if (key === 'include' || key === 'exclude') {
      // Count (or stop counting) one token that has no reliable price. Only keys of tokens the app holds.
      const k2 = str(value, 200);
      const exists = data.sources.some((s) => (s.accounts || []).some((a) => (a.holdings || []).some((h) => Calc.holdKey(h) === k2)));
      if (!exists) return { ok: false };
      const inc = new Set(data.prefs.include || []);
      if (key === 'include') inc.add(k2); else inc.delete(k2);
      data.prefs.include = [...inc];
    } else if (key === 'openAtLogin') {
      data.prefs.openAtLogin = !!value;
      if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!value, args: ['--hidden'] });
    } else if (key === 'theme') {
      // Light, dark or follow Windows. Only these three values are kept.
      if (!['system', 'light', 'dark'].includes(value)) return { ok: false };
      data.prefs.theme = value;
      nativeTheme.themeSource = value;
    } else return { ok: false };
    save(); snapshot(); push();
    return { ok: true };
  });
  handle('open:help', ({ which }) => { if (HELP[which]) shell.openExternal(HELP[which]); return { ok: true }; });
  handle('open:folder', () => { shell.openPath(store.dir); return { ok: true }; });
  handle('update:check', () => updates.check(true));
  handle('update:install', () => updates.install());
}

function denyPermissions(ses) {
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
}

// Used by the build checks: starts the window against an empty temporary folder, confirms the page drew, and exits.
function smokeTest() {
  store = createStore(path.join(app.getPath('temp'), 'amm-smoke-' + process.pid), { available: () => false, encrypt: () => { throw new Error('off'); }, decrypt: () => { throw new Error('off'); } });
  data = store.load();
  registerIpc();
  createWindow(false);
  const fail = () => app.exit(3);
  const t = setTimeout(fail, 30000);
  win.webContents.on('did-fail-load', fail);
  win.webContents.on('did-finish-load', () => setTimeout(async () => {
    try {
      const ok = await win.webContents.executeJavaScript("typeof window.api === 'object' && document.querySelector('#foot').textContent.includes('All My Money')");
      clearTimeout(t); app.exit(ok ? 0 : 4);
    } catch { fail(); }
  }, 3000));
}

/* ---------- start ---------- */
// Must happen before the app is ready. standard + secure gives the page a normal origin (app://bundle) that the
// page's CSP 'self' matches; no fetch, CORS, service-worker or streaming privileges are granted.
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);
app.on('second-instance', showWindow);
app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => { quitting = true; });

app.whenReady().then(() => {
  // Nothing in the app needs the camera, microphone, location or other device permissions: refuse them all.
  app.on('session-created', denyPermissions);
  // No window may embed another page or open one the app didn't plan for.
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (ev) => ev.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' })); // windows that allow pop-ups set their own handler after this
  });
  denyPermissions(session.defaultSession);
  if (SMOKE) return smokeTest();
  netx.setUserAgent(app.getVersion());
  // Node's own fetch first: CoinGecko answered PowerShell but not the app's Chromium requests on Pat's PC.
  // If Node can't connect at all (for example, a network that only works through Windows' proxy settings),
  // the same request goes through Electron's network stack. A timeout or an answer of any kind is final.
  // API requests: Node's own fetch first (CoinGecko answered PowerShell but not the app's Chromium requests on
  // Pat's PC). If Node can't connect at all (for example, a network that only works through Windows' proxy
  // settings), the same request goes through Electron's network stack. A timeout or an answer of any kind is final.
  netx.http.fetch = async (u, o) => {
    // One-time calls are never sent twice: Schwab's sign-in code exchange and Plaid's token exchange and removal.
    if (/^https:\/\/(api\.schwabapi\.com\/v1\/oauth\/token|(production|sandbox)\.plaid\.com\/item\/(public_token\/exchange|remove))$/.test(String(u))) return globalThis.fetch(u, o);
    try { return await globalThis.fetch(u, o); }
    catch (e) { if (e && e.name === 'AbortError') throw e; return electronFetch(u, o); }
  };
  store = createStore(DEMO ? path.join(app.getPath('temp'), 'amm-demo') : app.getPath('userData'), crypt());
  data = DEMO ? demo.data() : store.load();
  if (!DEMO) removeOldSignInData();
  // History written before 1.1.1 is wrong: 1.0.x priced an airdropped token in the millions and 1.1.0 left out
  // Hyperliquid's tokens. Start the chart again from 1.1.1's first complete total. Done once.
  if (!DEMO && data.snapsVersion !== 2) { data.snaps = {}; data.snapsVersion = 2; save(); }
  if (!DEMO) { try { netx.allowSolanaRpc(secret('solana.rpc')); } catch { /* an old non-https setting: ignored */ } }
  if (DEMO) px = demo.prices();
  else if (data.lastPrices && data.lastPrices.px) {
    // Last prices from CoinGecko, until it answers again. at stays 0, so no history is written from them.
    const lp = data.lastPrices;
    px = { px: { ...lp.px }, ch: { ...(lp.ch || {}) }, liq: { ...(lp.liq || {}) }, at: 0, savedAt: lp.at || 0, err: '' };
  }
  Menu.setApplicationMenu(null);
  registerIpc();
  if (app.isPackaged && data.prefs.openAtLogin) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  createWindow(!HIDDEN_START);
  createTray();
  updates.start({ onChange: () => { createTray(); push(); } });
  tick(false);
  setInterval(() => tick(false), 60e3);
  if (process.env.AMM_SHOT && !app.isPackaged) require('./shot')(win, process.env.AMM_SHOT);
}).catch((e) => { dialog.showErrorBox('All My Money could not start', String(e && e.stack || e)); app.exit(1); });
