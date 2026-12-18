// Checks that an update was signed with the owner's own key before it is installed.
// GitHub alone isn't trusted: each release carries a small manifest naming the app, version, file, size and SHA-512,
// signed with an Ed25519 key the owner keeps offline (see tools/sign-release.js). The public keys are compiled in.
const crypto = require('crypto');

const APP = 'all-my-money';

function newer(a, b) { // true when version a is higher than b (x.y.z)
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

// Returns null when the update is good, or a reason in words.
function verifyRelease({ manifestText, sigB64, keys, file, version, current }) {
  if (!keys || !keys.length) return 'no signing key is set up in this copy of the app';
  if (typeof manifestText !== 'string' || !manifestText || typeof sigB64 !== 'string' || !sigB64.trim()) return 'the update has no signature';
  let sig;
  try { sig = Buffer.from(sigB64.trim(), 'base64'); } catch { return 'the signature is unreadable'; }
  if (sig.length !== 64) return 'the signature is unreadable';
  const msg = Buffer.from(manifestText, 'utf8');
  const ok = keys.some((k) => {
    try { return crypto.verify(null, msg, crypto.createPublicKey({ key: Buffer.from(k.spki, 'base64'), format: 'der', type: 'spki' }), sig); } catch { return false; }
  });
  if (!ok) return 'the signature does not match the owner\u2019s key';
  let m;
  try { m = JSON.parse(manifestText); } catch { return 'the manifest is unreadable'; }
  if (m.app !== APP) return 'the manifest is for another app';
  if (m.version !== version) return 'the manifest is for another version';
  if (!newer(m.version, current)) return 'the update is not newer than this version';
  if (m.file !== file.name) return 'the manifest names another file';
  if (Number(m.size) !== file.size) return 'the file size does not match';
  if (m.sha512 !== file.sha512) return 'the file does not match its signed checksum';
  return null;
}

function manifest({ version, file, size, sha512 }) {
  // Fixed key order, so the signed bytes are the same everywhere.
  return JSON.stringify({ app: APP, version, file, size, sha512 });
}

module.exports = { verifyRelease, manifest, newer, APP };
