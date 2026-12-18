// Plaid, for banks, cards and other brokerages. Plaid's free Trial plan allows up to 10 connected logins.
// Bank sign-in happens on Plaid's own page; the app only ever holds Plaid's access token.
const { req, HttpError } = require('../net');

const HOSTS = { production: 'https://production.plaid.com', sandbox: 'https://sandbox.plaid.com' };
const DONE_URL = 'https://127.0.0.1:8183/plaid-done';

function client(keys) {
  const root = HOSTS[keys.env] || HOSTS.production;
  return (path, body) => req(root + path, { method: 'POST', json: { client_id: keys.clientId, secret: keys.secret, ...body } });
}

function plaidError(e) {
  if (!(e instanceof HttpError)) return e;
  let j = {};
  try { j = JSON.parse(e.body); } catch { /* ignore */ }
  const err = new Error(j.display_message || j.error_message || e.message);
  err.code = j.error_code;
  err.needsLogin = ['ITEM_LOGIN_REQUIRED', 'PENDING_EXPIRATION', 'PENDING_DISCONNECT', 'ACCESS_NOT_GRANTED'].includes(j.error_code);
  return err;
}

// kind: 'bank' (checking, savings, cards) or 'invest' (brokerage and retirement). accessToken: reconnect an existing login.
async function createLink(keys, { kind, userId, accessToken }) {
  const call = client(keys);
  const body = {
    client_name: 'All My Money', language: 'en', country_codes: ['US'], user: { client_user_id: userId },
    hosted_link: { completion_redirect_uri: DONE_URL, url_lifetime_seconds: 1800 }
  };
  if (accessToken) body.access_token = accessToken;
  else if (kind === 'invest') body.products = ['investments'];
  else { body.products = ['transactions']; body.transactions = { days_requested: 730 }; }
  try {
    const r = await call('/link/token/create', body);
    return { linkToken: r.link_token, url: r.hosted_link_url };
  } catch (e) { throw plaidError(e); }
}

// After the Plaid window finishes, collect the result of the session.
async function linkResult(keys, linkToken, { tries = 20, wait = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const call = client(keys);
  for (let i = 0; i < tries; i++) {
    let r;
    try { r = await call('/link/token/get', { link_token: linkToken }); } catch (e) { throw plaidError(e); }
    const sessions = r.link_sessions || [];
    const items = [];
    let finished = false, exited = false;
    for (const s of sessions) {
      if (s.finished_at || s.results || s.on_success || s.exit || s.on_exit) finished = true;
      if ((s.exit || s.on_exit) && !s.results && !s.on_success) exited = true;
      for (const it of (s.results && s.results.item_add_results) || []) items.push({ publicToken: it.public_token, institution: it.institution || null, accounts: it.accounts || [] });
      if (!items.length && s.on_success && s.on_success.public_token) items.push({ publicToken: s.on_success.public_token, institution: s.on_success.metadata && s.on_success.metadata.institution, accounts: [] });
    }
    if (items.length) return { items };
    if (finished && exited) return { items: [], cancelled: true };
    if (finished && sessions.some((s) => s.results && !(s.results.item_add_results || []).length)) return { items: [] };
    await sleep(wait);
  }
  return { items: [], timedOut: true };
}

async function exchange(keys, publicToken) {
  try {
    const r = await client(keys)('/item/public_token/exchange', { public_token: publicToken });
    return { accessToken: r.access_token, itemId: r.item_id };
  } catch (e) { throw plaidError(e); }
}

const CAT = (a) => {
  if (a.type === 'credit' || a.type === 'loan') return 'debt';
  if (a.type === 'depository') return 'cash';
  if (a.type === 'investment' || a.type === 'brokerage') return /ira|roth|401|403|457|retirement|pension|keogh|sep|simple|hsa|529/i.test(a.subtype || '') ? 'retire' : 'invest';
  return 'invest';
};

function mapAccounts(accounts, holdings, securities) {
  const sec = {};
  for (const s of securities || []) sec[s.security_id] = s;
  return (accounts || []).map((a) => {
    const b = a.balances || {};
    const cat = CAT(a);
    const value = Number(b.current ?? b.available ?? 0) || 0;
    const hs = (holdings || []).filter((h) => h.account_id === a.account_id).map((h) => {
      const s = sec[h.security_id] || {};
      const isCash = s.is_cash_equivalent || s.type === 'cash';
      return { kind: 'security', sym: isCash ? 'Cash' : (s.ticker_symbol || s.name || '?'), name: s.name || s.ticker_symbol || '', qty: Number(h.quantity) || 0, usd: Number(h.institution_value) || 0, type: s.type || '' };
    });
    return { id: 'plaid:' + a.account_id, name: a.official_name || a.name || 'Account', last: a.mask || '', guessCat: cat, value, holdings: hs, plaidType: a.type, plaidSubtype: a.subtype };
  });
}

async function fetchAccounts(keys, accessToken, kind) {
  const call = client(keys);
  try {
    const r = await call('/accounts/get', { access_token: accessToken });
    let holdings = [], securities = [];
    if (kind === 'invest') {
      try {
        const h = await call('/investments/holdings/get', { access_token: accessToken });
        holdings = h.holdings || []; securities = h.securities || [];
        // Investment balances from holdings are fresher than the account summary.
        const sum = {};
        for (const x of holdings) sum[x.account_id] = (sum[x.account_id] || 0) + (Number(x.institution_value) || 0);
        for (const a of r.accounts || []) if (sum[a.account_id] && a.balances && a.balances.current == null) a.balances.current = sum[a.account_id];
      } catch (e) { const pe = plaidError(e); if (pe.needsLogin) throw pe; }
    }
    return { accounts: mapAccounts(r.accounts, holdings, securities), institutionId: r.item && r.item.institution_id };
  } catch (e) { throw plaidError(e); }
}

// Pulls up to two years of transactions once, to estimate past bank balances.
// Returns null while Plaid is still gathering history.
async function transactionHistory(keys, accessToken) {
  const call = client(keys);
  let cursor, added = [], more = true, guard = 0;
  while (more && guard++ < 60) {
    let r;
    try { r = await call('/transactions/sync', { access_token: accessToken, cursor, count: 500 }); } catch (e) { throw plaidError(e); }
    if (r.transactions_update_status && r.transactions_update_status !== 'HISTORICAL_UPDATE_COMPLETE' && !cursor && !(r.added || []).length) return null;
    added = added.concat(r.added || []);
    cursor = r.next_cursor;
    more = r.has_more;
  }
  return added.map((t) => ({ account: 'plaid:' + t.account_id, date: t.date, amount: Number(t.amount) || 0, pending: !!t.pending }));
}

// Balance at the end of each past day: today's balance plus money that left after that day, minus money that came in.
function balanceHistory(current, txns, today) {
  const net = {};
  for (const t of txns) if (!t.pending) net[t.date] = (net[t.date] || 0) + t.amount; // Plaid: positive amount = money out
  const days = Object.keys(net).sort();
  if (!days.length) return [];
  const out = [];
  let bal = current;
  const end = new Date(today + 'T00:00:00');
  const start = new Date(days[0] + 'T00:00:00');
  start.setDate(start.getDate() - 1); // include the day before the oldest transaction
  for (let d = new Date(end); d >= start; d.setDate(d.getDate() - 1)) {
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    out.push([key, Math.round(bal * 100) / 100]);
    bal += net[key] || 0; // step back across this day's transactions
  }
  return out.reverse();
}

async function institutionName(keys, id) {
  if (!id) return null;
  try { const r = await client(keys)('/institutions/get_by_id', { institution_id: id, country_codes: ['US'] }); return r.institution && r.institution.name; } catch { return null; }
}

async function removeItem(keys, accessToken) {
  try { await client(keys)('/item/remove', { access_token: accessToken }); } catch { /* already gone */ }
}

module.exports = { DONE_URL, createLink, linkResult, exchange, fetchAccounts, transactionHistory, balanceHistory, institutionName, removeItem, mapAccounts, plaidError };
