// Small HTTP helper. The main process swaps in Electron's net.fetch, which uses Windows' own network settings.
class HttpError extends Error {
  constructor(status, body, url) {
    let msg = 'HTTP ' + status;
    try {
      const j = typeof body === 'string' ? JSON.parse(body) : body;
      const m = j && (j.error_message || j.error_description || j.message || j.error || (j.errors && j.errors[0] && (j.errors[0].detail || j.errors[0].message)));
      if (m) msg += ': ' + (typeof m === 'string' ? m : JSON.stringify(m));
    } catch { /* not JSON */ }
    super(msg);
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

const http = { fetch: (...a) => globalThis.fetch(...a) };
// The app's name and version only: no owner, link or other detail that would tie a request to a person.
let UA = 'AllMyMoney';
function setUserAgent(version) { UA = /^\d+\.\d+\.\d+$/.test(String(version)) ? 'AllMyMoney/' + version : 'AllMyMoney'; }

/* ---------- allowlist ----------
   Every request the app makes goes through req(), and req() refuses anything not listed here: https only, fixed
   hosts, and for each host only the read-only calls the app uses. So the app can't place a trade, move money or
   send a transaction even if a bug or a tampered setting asked it to. JSON-RPC hosts also have a method list. */
const ADDR = '[A-Za-z0-9]{20,100}';
const BLOCKSCOUT_PATH = new RegExp('^/api/v2/addresses/0x[0-9a-fA-F]{40}(/token-balances)?$');
const { EVM } = require('./tokens');
const LISTED = new Set(Object.values(EVM).flatMap((m) => Object.keys(m)));
// eth_call is allowed only as balanceOf(an address) on a listed token contract.
function rpcCallOk(c) {
  if (!Array.isArray(c.params) || c.params.length !== 2 || c.params[1] !== 'latest') return false;
  if (c.method === 'eth_getBalance') return /^0x[0-9a-fA-F]{40}$/.test(String(c.params[0]));
  const p = c.params[0];
  return !!p && typeof p === 'object' && Object.keys(p).sort().join() === 'data,to' && LISTED.has(String(p.to)) && /^0x70a08231000000000000000000000000[0-9a-f]{40}$/.test(String(p.data));
}
const RULES = [
  // Schwab: sign-in tokens, account balances and positions, account nicknames. No orders, no transfers.
  { host: 'api.schwabapi.com', allow: [['POST', /^\/v1\/oauth\/token$/], ['GET', /^\/trader\/v1\/accounts$/], ['GET', /^\/trader\/v1\/userPreference$/]] },
  // Plaid: link, read balances, holdings and transactions, and remove a connection.
  { host: /^(production|sandbox)\.plaid\.com$/, allow: [['POST', /^\/(link\/token\/create|link\/token\/get|item\/public_token\/exchange|item\/remove|accounts\/get|investments\/holdings\/get|transactions\/sync|institutions\/get_by_id)$/]] },
  { host: 'api.coingecko.com', allow: [['GET', /^\/api\/v3\/(simple\/price|coins\/[a-z0-9-]{1,80}\/market_chart)$/]] },
  // Hyperliquid's /info is read-only. Its trading endpoint, /exchange, is not listed.
  { host: 'api.hyperliquid.xyz', allow: [['POST', /^\/info$/]] },
  { host: 'rpc.hyperliquid.xyz', allow: [['POST', /^\/evm$/]], rpc: ['eth_getBalance'] },
  { host: /^(eth|base|arbitrum|unichain)\.blockscout\.com$|^explorer\.optimism\.io$/, allow: [['GET', BLOCKSCOUT_PATH]] },
  // Public RPC nodes, used without a key: a coin balance, and a token balance (balanceOf) for the listed contracts
  // only. Every call is read-only; sending a transaction is not on the method list.
  { host: /^(ethereum|arbitrum-one|base|optimism|polygon-bor|avalanche-c-chain|bsc)-rpc\.publicnode\.com$/, allow: [['POST', /^\/?$/]], rpc: ['eth_getBalance', 'eth_call'], callCheck: rpcCallOk },
  // Pendle: a read-only list of the address's positions and their dollar values, and the held markets' details.
  { host: 'api-v2.pendle.finance', allow: [['GET', /^\/core\/v1\/dashboard\/positions\/database\/0x[0-9a-f]{40}$/], ['GET', /^\/core\/v1\/markets\/all$/]] },
  // Lighter: the public account read, by address or by account number. Its trading endpoints are not listed.
  { host: 'mainnet.zklighter.elliot.ai', allow: [['GET', /^\/api\/v1\/account$/]] },
  // Polymarket: the public profile (to find the proxy wallet that holds positions) and the public positions list.
  { host: 'gamma-api.polymarket.com', allow: [['GET', /^\/public-profile$/]] },
  { host: 'data-api.polymarket.com', allow: [['GET', /^\/v2\/positions$/]] },
  { host: 'api.g.alchemy.com', allow: [['POST', /^\/data\/v1\/[A-Za-z0-9_-]{1,100}\/assets\/tokens\/by-address$/]] },
  { host: 'api.mainnet-beta.solana.com', allow: [['POST', /^\/?$/]], rpc: ['getBalance', 'getTokenAccountsByOwner', 'getProgramAccounts'] },
  { host: 'lite-api.jup.ag', allow: [['GET', /^\/tokens\/v2\/search$/]] },
  { host: /^(mempool\.space|blockstream\.info)$/, allow: [['GET', new RegExp('^/api/address/' + ADDR + '$')]] },
  // The signed manifest of an update, from this app's own releases only.
  { host: 'github.com', follow: true, allow: [['GET', /^\/patjaeg\/all-my-money\/releases\/download\/v\d+\.\d+\.\d+\/[A-Za-z0-9._-]+\.exe\.manifest\.(json|sig)$/]] },
  // GitHub sends release files from its file host. That host is allowed only as the next hop of a redirect from
  // the release address above, never as a first request. The files themselves are checked against the signature.
  { host: /^(objects|release-assets)\.githubusercontent\.com$/, hopOnly: true, allow: [['GET', /^\/github-production-release-asset[A-Za-z0-9/._-]*$/]] },
  { host: 'api.blockchair.com', allow: [['GET', new RegExp('^/zcash/dashboards/address/' + ADDR + '$')]] }
];
const extra = []; // hosts the user set up, such as their own Solana RPC server
// The user's own Solana RPC server: the same read-only methods as the public one.
function allowSolanaRpc(url) {
  extra.length = 0;
  if (!url) return;
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('The Solana RPC address must start with https://');
  extra.push({ host: u.hostname, allow: [['POST', /^\/.*$/]], rpc: ['getBalance', 'getTokenAccountsByOwner', 'getProgramAccounts'] });
}
const ruleFor = (url) => { const u = new URL(url); return [...RULES, ...extra].find((r) => (typeof r.host === 'string' ? r.host === u.hostname : r.host.test(u.hostname))) || {}; };
function check(url, method, json, hop = false) {
  let u;
  try { u = new URL(url); } catch { return 'not a web address'; }
  if (u.protocol !== 'https:') return 'not https';
  if (u.username || u.password || u.port) return 'unexpected address form';
  const rule = [...RULES, ...extra].find((r) => (typeof r.host === 'string' ? r.host === u.hostname : r.host.test(u.hostname)));
  if (!rule) return 'host not on the list';
  if (rule.hopOnly && !hop) return 'host only allowed as a redirect';
  if (!rule.allow.some(([m, p]) => m === method && p.test(u.pathname))) return method + ' ' + u.pathname + ' not allowed';
  if (rule.rpc) {
    const calls = Array.isArray(json) ? json : [json];
    if (!calls.length || !calls.every((c) => c && rule.rpc.includes(c.method))) return 'RPC method not allowed';
    if (rule.callCheck && !calls.every((c) => rule.callCheck(c))) return 'RPC call not allowed';
  }
  return '';
}

async function req(url, opts = {}) {
  const { method = 'GET', headers = {}, body, json, form, timeout = 25000, raw = false } = opts;
  const why = check(url, method, json);
  if (why) { const e = new Error('Blocked a request the app does not make (' + why + ')'); e.blocked = true; throw e; }
  if (body !== undefined && json === undefined && form === undefined) throw Object.assign(new Error('Blocked a raw request body'), { blocked: true });
  // A plain, non-browser User-Agent instead of Electron's Chrome-like one.
  const h = { Accept: 'application/json', 'User-Agent': UA, ...headers };
  let b = body;
  if (json !== undefined) { b = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
  if (form !== undefined) { b = new URLSearchParams(form).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  // Every redirect is refused, so nothing (a Plaid secret, say) can be sent on to another site, except for this
  // app's update files on GitHub: those may follow one redirect, a GET to GitHub's own file host, without the
  // original headers.
  let res, cur = url;
  try {
    for (let hop = 0; ; hop++) {
      try {
        res = await http.fetch(cur, hop ? { method: 'GET', headers: { Accept: h.Accept, 'User-Agent': UA }, redirect: 'manual', signal: ctl.signal } : { method, headers: h, body: b, redirect: 'manual', signal: ctl.signal });
      } catch (e) {
        const err = new Error(e.name === 'AbortError' ? 'The request timed out' : 'Could not reach ' + new URL(cur).host);
        err.network = true;
        throw err;
      }
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const loc = res.headers && res.headers.get && res.headers.get('location');
      const next = loc ? new URL(loc, cur).toString() : '';
      const no = !next ? 'redirect with no address' : method !== 'GET' ? 'redirect of a ' + method : hop >= 1 ? 'too many redirects'
        : !ruleFor(url).follow ? 'redirect from ' + new URL(url).hostname : check(next, 'GET', undefined, true);
      if (no) { const e = new Error('Blocked a request the app does not make (' + no + ')'); e.blocked = true; throw e; }
      cur = next;
    }
  } finally { clearTimeout(t); }
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, text, url);
  if (raw) return text;
  try { return text ? JSON.parse(text) : null; } catch { return text; }
}

// A short reason for a failed request, for the "Not read" line. Never includes the address or the request.
function reason(e) {
  if (!e) return 'unknown error';
  if (e.blocked) return 'blocked by the app';
  if (e.status) return 'HTTP ' + e.status;
  if (e.network) return /timed out/.test(e.message) ? 'timed out' : 'no connection';
  return 'unexpected answer';
}

module.exports = { req, http, HttpError, check, allowSolanaRpc, reason, setUserAgent };
