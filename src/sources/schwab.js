// Schwab's own Trader API (free for individual developers at developer.schwab.com).
// Sign-in uses Schwab's login page; the app never sees the Schwab password.
// Schwab ends each sign-in after 7 days, so the app asks for a fresh sign-in about once a week.
const { req, HttpError } = require('../net');

const API = 'https://api.schwabapi.com';
const DEFAULT_CALLBACK = 'https://127.0.0.1:8182';
const WEEK = 7 * 24 * 3600 * 1000;

function authUrl(appKey, callback, state) {
  return `${API}/v1/oauth/authorize?response_type=code&client_id=${encodeURIComponent(appKey)}&redirect_uri=${encodeURIComponent(callback)}` + (state ? '&state=' + encodeURIComponent(state) : '');
}

// state is the random value sent with the sign-in link. If Schwab sends one back, it must be ours: that stops a
// link someone else started from finishing in this app. (Schwab's reply is caught by the app itself, or pasted.)
function codeFrom(redirectedUrl, state) {
  const u = new URL(redirectedUrl);
  const back = u.searchParams.get('state');
  if (state && back != null && back !== state) throw new Error("That sign-in wasn't started by this app. Press Sign in to Schwab again.");
  const err = u.searchParams.get('error');
  if (err) throw new Error('Schwab sign-in was cancelled or refused (' + err + ').');
  const code = u.searchParams.get('code'); // URLSearchParams turns %40 back into @, which Schwab needs
  if (!code) throw new Error("Schwab's reply had no sign-in code.");
  return code;
}

function basic(appKey, appSecret) {
  return 'Basic ' + Buffer.from(appKey + ':' + appSecret).toString('base64');
}

async function exchangeCode({ appKey, appSecret, callback }, code, now = Date.now()) {
  const r = await req(`${API}/v1/oauth/token`, { method: 'POST', headers: { Authorization: basic(appKey, appSecret) }, form: { grant_type: 'authorization_code', code, redirect_uri: callback } });
  return { access_token: r.access_token, refresh_token: r.refresh_token, expires_at: now + (Number(r.expires_in) || 1800) * 1000, refresh_expires_at: now + WEEK };
}

class NeedsSignIn extends Error { constructor(msg) { super(msg || 'Schwab needs you to sign in again.'); this.needsLogin = true; } }

// Returns a working access token, refreshing it when it's close to expiring.
async function accessToken(keys, tokens, saveTokens, now = Date.now()) {
  if (!tokens || !tokens.refresh_token) throw new NeedsSignIn('Sign in to Schwab to start syncing.');
  if (tokens.access_token && tokens.expires_at - now > 60000) return tokens.access_token;
  if (tokens.refresh_expires_at && tokens.refresh_expires_at <= now) throw new NeedsSignIn();
  try {
    const r = await req(`${API}/v1/oauth/token`, { method: 'POST', headers: { Authorization: basic(keys.appKey, keys.appSecret) }, form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token } });
    const next = { ...tokens, access_token: r.access_token, refresh_token: r.refresh_token || tokens.refresh_token, expires_at: now + (Number(r.expires_in) || 1800) * 1000 };
    saveTokens(next);
    return next.access_token;
  } catch (e) {
    if (e instanceof HttpError && (e.status === 400 || e.status === 401)) throw new NeedsSignIn();
    throw e;
  }
}

const RETIRE = /\b(ira|roth|401\s?k|403\s?b|sep|simple|retire|hsa)\b/i;

function mapAccounts(list, prefs) {
  const names = {};
  for (const a of (prefs && prefs.accounts) || []) names[a.accountNumber] = a.nickName || '';
  return (Array.isArray(list) ? list : []).map((x) => {
    const s = x.securitiesAccount || x;
    const num = String(s.accountNumber || '');
    const last = num.slice(-3);
    const nick = names[num] || '';
    const bal = s.currentBalances || {}, agg = x.aggregatedBalance || {};
    const value = Number(agg.liquidationValue ?? bal.liquidationValue ?? bal.equity ?? 0) || 0;
    const holdings = (s.positions || []).map((p) => {
      const ins = p.instrument || {};
      const qty = (Number(p.longQuantity) || 0) - (Number(p.shortQuantity) || 0);
      return { kind: 'security', sym: ins.symbol || ins.cusip || '?', name: ins.description || ins.symbol || '', qty, usd: Number(p.marketValue) || 0, type: ins.assetType || '' };
    });
    const cash = Number(bal.cashBalance ?? 0) + Number(bal.moneyMarketFund ?? 0);
    if (cash) holdings.push({ kind: 'security', sym: 'Cash', name: 'Cash and money market', qty: null, usd: cash, type: 'CASH' });
    return { id: 'schwab:' + num, name: nick || ('Schwab ' + (s.type ? s.type.toLowerCase() + ' ' : '') + '…' + last), last, guessCat: RETIRE.test(nick) ? 'retire' : 'invest', value, holdings };
  });
}

async function fetchAccounts(token) {
  const h = { Authorization: 'Bearer ' + token };
  const [accounts, prefs] = await Promise.all([
    req(`${API}/trader/v1/accounts?fields=positions`, { headers: h }),
    req(`${API}/trader/v1/userPreference`, { headers: h }).catch(() => null)
  ]);
  return mapAccounts(accounts, Array.isArray(prefs) ? prefs[0] : prefs);
}

module.exports = { DEFAULT_CALLBACK, WEEK, authUrl, codeFrom, exchangeCode, accessToken, fetchAccounts, mapAccounts, NeedsSignIn };
