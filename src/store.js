// Saves app data in the user's app-data folder, encrypted with the OS keystore (Windows DPAPI through Electron's
// safeStorage) so balances and wallet addresses are unreadable outside this Windows account. Keys and tokens go
// in a separate file, each one encrypted the same way. Older versions wrote data.json in plain text; it is moved
// into the encrypted file the first time this version starts.
const fs = require('fs');
const path = require('path');

function atomicWrite(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function createStore(dir, crypt) {
  fs.mkdirSync(dir, { recursive: true });
  const dataFile = path.join(dir, 'data.json');   // plain text: only when encryption isn't available
  const encFile = path.join(dir, 'data.enc');
  const secretFile = path.join(dir, 'secrets.json');

  const blank = () => ({ version: 1, sources: [], snaps: {}, prefs: { hidden: [], include: [], openAtLogin: true }, settings: {}, backfill: {} });

  const parse = (text) => { const d = JSON.parse(text); return { ...blank(), ...d, prefs: { ...blank().prefs, ...(d.prefs || {}) } }; };
  const keepBroken = (f) => { try { fs.copyFileSync(f, f + '.broken-' + Date.now()); } catch { /* ignore */ } };

  function load() {
    if (fs.existsSync(encFile)) {
      try {
        const d = parse(crypt.decrypt(Buffer.from(fs.readFileSync(encFile, 'utf8'), 'base64')));
        try { fs.rmSync(dataFile, { force: true }); } catch { /* a plain copy left by an interrupted move */ }
        return d;
      }
      catch { keepBroken(encFile); return blank(); } // kept for recovery, never overwritten in place
    }
    try {
      const d = parse(fs.readFileSync(dataFile, 'utf8'));
      if (crypt.available()) { save(d); try { fs.rmSync(dataFile); } catch { /* ignore */ } } // move to the encrypted file
      return d;
    } catch (e) {
      if (e.code !== 'ENOENT') keepBroken(dataFile);
      return blank();
    }
  }
  function save(d) {
    if (crypt.available()) atomicWrite(encFile, crypt.encrypt(JSON.stringify(d)).toString('base64'));
    else atomicWrite(dataFile, JSON.stringify(d));
  }

  function readSecrets() { try { return JSON.parse(fs.readFileSync(secretFile, 'utf8')); } catch { return {}; } }
  function getSecret(key) {
    const s = readSecrets()[key];
    if (!s) return null;
    try { return crypt.decrypt(Buffer.from(s, 'base64')); } catch { return null; }
  }
  function setSecret(key, value) {
    const all = readSecrets();
    if (value == null || value === '') delete all[key];
    else {
      if (!crypt.available()) throw new Error("Windows secure storage isn't available, so the key wasn't saved.");
      all[key] = crypt.encrypt(String(value)).toString('base64');
    }
    atomicWrite(secretFile, JSON.stringify(all));
  }
  const hasSecret = (key) => !!readSecrets()[key];
  const secretKeys = () => Object.keys(readSecrets());

  return { load, save, getSecret, setSecret, hasSecret, secretKeys, dir };
}

module.exports = { createStore };
