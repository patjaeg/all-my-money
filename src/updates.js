// Automatic updates from this app's own GitHub Releases page.
// electron-updater downloads over HTTPS and checks the file's SHA-512 against the release's latest.yml. On top of
// that, every update must carry a manifest signed with the owner's own key (src/updatesig.js), checked before
// electron-updater will install it. Updates install quietly the next time the app quits or restarts.
const { app, Notification } = require('electron');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { req } = require('./net');
const { verifyRelease } = require('./updatesig');
const KEYS = require('./update-keys.json').keys || [];
const REPO = 'patjaeg/all-my-money';

let updater = null;
let st = { state: app.isPackaged ? 'idle' : 'off', version: null, msg: '' };
let onChange = () => {};
let pending = null; // the update being downloaded
const set = (x) => { st = { ...st, msg: '', ...x }; onChange(); };
const SIX_HOURS = 6 * 3600e3;

function start(opts) {
  onChange = opts.onChange || onChange;
  if (!app.isPackaged) return;
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.logger = null; // nothing about updates is written to disk
  updater.disableWebInstaller = true;
  // electron-updater's own signature check only runs for code-signed apps, so replace it with ours. A reason
  // returned here makes electron-updater delete the download and stop before 'update-downloaded'.
  if (typeof updater.verifySignature !== 'function') throw new Error('electron-updater changed: no verifySignature');
  updater.verifySignature = (file) => checkSigned(file).catch(() => 'the signature could not be checked');
  updater.on('checking-for-update', () => set({ state: 'checking' }));
  updater.on('update-not-available', () => set({ state: 'current', version: null, at: Date.now() }));
  updater.on('update-available', (i) => { pending = i; set({ state: 'downloading', version: i.version }); });
  updater.on('update-downloaded', (i) => {
    set({ state: 'ready', version: i.version });
    if (Notification.isSupported()) new Notification({ title: 'All My Money ' + i.version + ' is ready', body: 'It installs the next time the app restarts. Use Restart to update in the tray menu to do it now.' }).show();
  });
  updater.on('error', (e) => set({ state: 'error', msg: shortError(e) }));
  setTimeout(() => check(false), 15000);
  setInterval(() => check(false), SIX_HOURS);
}

async function checkSigned(file) {
  const info = pending;
  if (!info || !/^\d+\.\d+\.\d+$/.test(String(info.version))) return 'unknown update';
  const exe = (info.files || []).find((f) => /\.exe$/i.test(f.url || ''));
  const name = exe ? path.basename(String(exe.url)) : '';
  if (!/^[A-Za-z0-9._-]+\.exe$/.test(name)) return 'unexpected file name';
  const base = `https://github.com/${REPO}/releases/download/v${info.version}/${name}`;
  const [manifestText, sigB64] = await Promise.all([
    req(base + '.manifest.json', { raw: true }).catch(() => ''),
    req(base + '.manifest.sig', { raw: true }).catch(() => '')
  ]);
  const sha512 = await new Promise((res, rej) => { const h = crypto.createHash('sha512'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('base64'))).on('error', rej); });
  const size = fs.statSync(file).size;
  return verifyRelease({ manifestText, sigB64, keys: KEYS, file: { name, size, sha512 }, version: String(info.version), current: app.getVersion() });
}

function shortError(e) {
  const m = String((e && e.message) || e || '');
  if (/ERR_UPDATER_INVALID_SIGNATURE|not signed by the application owner/i.test(m)) return KEYS.length ? "This update wasn't signed by you, so it wasn't installed." : 'Updates are off until your signing key is set up.';
  if (/net::|ENOTFOUND|ETIMEDOUT|ECONNRESET|getaddrinfo/i.test(m)) return "Couldn't reach GitHub to check for updates.";
  if (/sha512|checksum/i.test(m)) return "The downloaded update didn't match its checksum, so it wasn't installed.";
  return "Couldn't check for updates.";
}

async function check(manual) {
  if (!updater) return { ok: false, msg: 'Updates only work in the installed app.' };
  if (st.state === 'downloading' || st.state === 'ready') return { ok: true };
  try { await updater.checkForUpdates(); return { ok: true }; } catch (e) { set({ state: 'error', msg: shortError(e) }); return manual ? { ok: false, msg: shortError(e) } : { ok: false }; }
}

function install() {
  if (!updater || st.state !== 'ready') return { ok: false, msg: 'No update is ready yet.' };
  setImmediate(() => updater.quitAndInstall(true, true)); // quiet install, then reopen the app
  return { ok: true };
}

function trayItems() {
  if (st.state === 'ready') return [{ label: 'Restart to update to ' + st.version, click: install }];
  if (st.state === 'downloading') return [{ label: 'Downloading update ' + st.version + '…', enabled: false }];
  if (st.state === 'off') return [];
  return [{ label: 'Check for updates', click: () => check(true) }];
}

module.exports = { start, check, install, trayItems, state: () => st };
