#!/usr/bin/env node
// Signs and publishes an All My Money release. Run it yourself on your own PC, never through an assistant.
//
//   node tools/sign-release.js --init --backup-file E:\all-my-money-backup-key.pem
//       Once. Makes two signing keys. The main one goes straight into a new Bitwarden secure note; the backup one
//       is written to the file you name (use a USB stick you keep somewhere safe, not this PC's drive).
//       Prints the two public keys to put in src/update-keys.json. Public keys aren't secret.
//
//   node tools/sign-release.js v1.2.0
//       For each release. Downloads the draft that GitHub built, checks GitHub's attestation that it was built
//       by this repository's workflow, shows you what you are about to sign, asks Bitwarden for the key (you type
//       your master password into Bitwarden's own prompt), signs, uploads the signature and publishes.
//
//   node tools/sign-release.js v1.2.0 --backup-file E:\all-my-money-backup-key.pem
//       Same, signing with the backup key instead of Bitwarden.
//
// Needs Node 22, the GitHub CLI (gh, signed in as you) and the Bitwarden CLI (bw). No npm packages.
// The private key is never written to this PC's disk, logged, put on a command line or kept after the run.
'use strict';
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const REPO = 'patjaeg/all-my-money';
const ITEM = 'All My Money update signing key';
const APP = 'all-my-money';

class Stop extends Error {}
const die = (m) => { throw new Stop(m); }; // thrown, so the finally blocks below always lock the vault and clean up
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, ...opts });
  if (r.error) die(`couldn't run ${cmd}. Is it installed?`);
  return r;
}
function must(cmd, args, opts) {
  const r = run(cmd, args, opts);
  if (r.status !== 0) die(`${cmd} ${args[0]} failed${r.stderr ? ': ' + String(r.stderr).trim().split('\n').pop() : ''}`);
  return r.stdout;
}
const ask = (q) => new Promise((res) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, (a) => { rl.close(); res(a.trim()); }); });
const spkiOf = (priv) => crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).toString('base64');
// Same bytes as src/updatesig.js manifest().
const manifest = ({ version, file, size, sha512 }) => JSON.stringify({ app: APP, version, file, size, sha512 });

// The public keys that the tagged version of the app was built with. Every installed copy checks updates against
// these, so a signature from any other key would publish a release that every copy refuses.
function parseKeys(text) {
  let keys;
  try { keys = JSON.parse(text).keys; } catch { die("couldn't read src/update-keys.json from the release tag."); }
  if (!Array.isArray(keys) || !keys.length) die('src/update-keys.json at the release tag holds no keys, so every copy would refuse this release.');
  for (const k of keys) {
    let o;
    try { o = crypto.createPublicKey({ key: Buffer.from(String(k.spki), 'base64'), format: 'der', type: 'spki' }); } catch { o = null; }
    if (!o || o.asymmetricKeyType !== 'ed25519') die('src/update-keys.json at the release tag holds something that is not an Ed25519 public key.');
  }
  return keys;
}
function keysAtTag(tag) {
  return parseKeys(must('gh', ['api', '-H', 'Accept: application/vnd.github.raw', `repos/${REPO}/contents/src/update-keys.json?ref=${encodeURIComponent(tag)}`]));
}

// Run before anything is uploaded: the key must be one the app trusts, and the signature must check out the same
// way the app checks it (src/updatesig.js), against those keys and this exact file. Returns null when it's good.
function checkSigned({ key, keys, text, sig, version, file, size, sha512 }) {
  const mine = spkiOf(key);
  const k = keys.find((x) => x.spki === mine);
  if (!k) return "the key you're signing with isn't one of the app's keys in src/update-keys.json, so every installed copy would refuse this release. Check that you picked the right Bitwarden item or backup file.";
  const raw = Buffer.from(sig, 'base64');
  const msg = Buffer.from(text, 'utf8');
  const ok = raw.length === 64 && keys.some((x) => { try { return crypto.verify(null, msg, crypto.createPublicKey({ key: Buffer.from(x.spki, 'base64'), format: 'der', type: 'spki' }), raw); } catch { return false; } });
  if (!ok) return "the signature didn't verify against the app's keys.";
  let m;
  try { m = JSON.parse(text); } catch { return 'the signed manifest is unreadable.'; }
  if (m.app !== APP || m.version !== version || m.file !== file || Number(m.size) !== size || m.sha512 !== sha512) return "the signed manifest doesn't match this installer.";
  return null;
}

// Bitwarden: you unlock it in its own prompt; the session lives only in this process and the vault is locked after.
function withBitwarden(fn) {
  const st = JSON.parse(must('bw', ['status']) || '{}');
  if (st.status === 'unauthenticated') die('sign in to the Bitwarden CLI first with: bw login');
  console.log('\nBitwarden will ask for your master password now.');
  const u = run('bw', ['unlock', '--raw'], { stdio: ['inherit', 'pipe', 'inherit'] });
  const session = String(u.stdout || '').trim();
  if (u.status !== 0 || !session) die('Bitwarden did not unlock.');
  const env = { ...process.env, BW_SESSION: session };
  try { return fn(env); } finally { run('bw', ['lock'], { env }); }
}

function findItem(env) {
  const list = JSON.parse(must('bw', ['list', 'items', '--search', ITEM], { env }) || '[]').filter((i) => i.name === ITEM);
  if (list.length !== 1) die(`expected exactly one Bitwarden item named "${ITEM}", found ${list.length}.`);
  return list[0];
}

async function init(backupFile) {
  if (!backupFile) die('name a file for the backup key with --backup-file, ideally on a USB stick.');
  if (fs.existsSync(backupFile)) die('that backup file already exists; pick a new name.');
  const main = crypto.generateKeyPairSync('ed25519'), backup = crypto.generateKeyPairSync('ed25519');
  withBitwarden((env) => {
    const existing = JSON.parse(must('bw', ['list', 'items', '--search', ITEM], { env }) || '[]').filter((i) => i.name === ITEM);
    if (existing.length) die(`a Bitwarden item named "${ITEM}" already exists. Delete it yourself first if you mean to replace it.`);
    const item = { type: 2, name: ITEM, notes: main.privateKey.export({ format: 'pem', type: 'pkcs8' }), secureNote: { type: 0 }, favorite: false, fields: [], login: null, folderId: null, organizationId: null, collectionIds: null, reprompt: 1 };
    const encoded = Buffer.from(JSON.stringify(item)).toString('base64');
    must('bw', ['create', 'item'], { env, input: encoded }); // the key goes in on stdin, never as an argument
    must('bw', ['sync'], { env });
  });
  fs.writeFileSync(backupFile, backup.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
  console.log(`\nDone. The main key is in Bitwarden as "${ITEM}". The backup key is in ${backupFile}.`);
  console.log('Keep the backup off this PC. Put these public keys in src/update-keys.json:\n');
  console.log(JSON.stringify({ keys: [{ id: 'main', spki: spkiOf(main.privateKey) }, { id: 'backup', spki: spkiOf(backup.privateKey) }] }, null, 2));
}

async function sign(tag, backupFile) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag || '')) die('give the release tag, like v1.2.0');
  const version = tag.slice(1);
  const rel = JSON.parse(must('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'isDraft,assets']));
  if (!rel.isDraft) die('that release is already published.');
  const keys = keysAtTag(tag);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amm-sign-'));
  try {
    must('gh', ['release', 'download', tag, '--repo', REPO, '--pattern', '*.exe', '--pattern', 'latest.yml', '--dir', dir]);
    const exes = fs.readdirSync(dir).filter((f) => f.endsWith('.exe'));
    if (exes.length !== 1) die('expected one installer in the draft.');
    const file = exes[0], fp = path.join(dir, file);
    // GitHub's attestation is what shows the file came from this repository's own release workflow, run from this
    // exact version tag on GitHub's own machines.
    const att = run('gh', ['attestation', 'verify', fp, '--repo', REPO,
      '--signer-workflow', 'github.com/' + REPO + '/.github/workflows/release.yml',
      '--source-ref', 'refs/tags/' + tag, '--deny-self-hosted-runners']);
    if (att.status !== 0) die("GitHub couldn't confirm this installer was built by your repository's workflow. Don't sign it.");
    const buf = fs.readFileSync(fp);
    const sha512 = crypto.createHash('sha512').update(buf).digest('base64');
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const yml = fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8');
    if (!new RegExp('^version: ' + version.replace(/\./g, '\\.') + '\\s*$', 'm').test(yml)) die('latest.yml is for another version.');
    if (!yml.includes('sha512: ' + sha512)) die("the installer doesn't match latest.yml.");
    if (!yml.includes(file)) die('latest.yml names another file.');
    const text = manifest({ version, file, size: buf.length, sha512 });
    console.log(`\nAbout to sign All My Money ${version}\n  File:    ${file}\n  Size:    ${buf.length.toLocaleString('en-US')} bytes\n  SHA-256: ${sha256}\n  Built by GitHub Actions in ${REPO} (attestation checked)`);
    if ((await ask('\nType sign to sign and publish it: ')) !== 'sign') die('not signed.');

    let pem;
    if (backupFile) pem = fs.readFileSync(backupFile);
    else pem = withBitwarden((env) => Buffer.from(String(findItem(env).notes || ''), 'utf8'));
    let key;
    try { key = crypto.createPrivateKey(pem); } catch { die("the key couldn't be read."); } finally { pem.fill(0); }
    const sig = crypto.sign(null, Buffer.from(text, 'utf8'), key).toString('base64');
    const bad = checkSigned({ key, keys, text, sig, version, file, size: buf.length, sha512 });
    if (bad) die(bad + ' Nothing was uploaded or published.');
    console.log('Checked: the key is the app\u2019s ' + keys.find((x) => x.spki === spkiOf(key)).id + ' key, and the signature verifies against this installer.');
    fs.writeFileSync(path.join(dir, file + '.manifest.json'), text);
    fs.writeFileSync(path.join(dir, file + '.manifest.sig'), sig);
    must('gh', ['release', 'upload', tag, path.join(dir, file + '.manifest.json'), path.join(dir, file + '.manifest.sig'), '--repo', REPO]);
    must('gh', ['release', 'edit', tag, '--draft=false', '--repo', REPO]);
    console.log(`\nPublished ${tag}. Installed copies will pick it up within about six hours.`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { checkSigned, parseKeys, manifest };

if (require.main === module) {
  const args = process.argv.slice(2);
  const bi = args.indexOf('--backup-file');
  const backupFile = bi >= 0 ? args[bi + 1] : null;
  (args.includes('--init') ? init(backupFile) : sign(args.find((a) => /^v\d/.test(a)), backupFile))
    .catch((e) => { console.error('\nStopped: ' + (e instanceof Stop ? e.message : 'something went wrong.')); process.exit(1); });
}
