/* global Calc, api */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n, d = 0) => n == null || isNaN(n) ? '–' : (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn = (n) => n == null || isNaN(n) ? '–' : (n >= 0 ? '+' : '−') + usd(Math.abs(n));
const pct = (n) => n == null || isNaN(n) || !isFinite(n) ? '–' : (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(1) + '%';
const short = (n) => Math.abs(n) >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : Math.abs(n) >= 1e3 ? '$' + Math.round(n / 1e3) + 'k' : '$' + Math.round(n);
const qtyf = (n) => n == null ? '–' : (+n).toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 1 ? 6 : Math.abs(n) < 1000 ? 4 : 2 });
const ago = (t) => { if (!t) return 'not yet'; const m = (Date.now() - t) / 6e4; return m < 2 ? 'just now' : m < 60 ? Math.round(m) + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
const shortAddr = (a) => a && a.length > 14 ? a.slice(0, 6) + '…' + a.slice(-4) : a || '';
const num = (v) => { const s = String(v ?? '').trim().replace(/[$,\s]/g, ''); if (s === '') return null; const x = Number(s); return isFinite(x) ? x : NaN; };
const dateStr = (t) => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

let S = null, range = '3M', fs = null, busyUi = {}, confirmDel = null, view = 'overview', hfilter = 'all', hoverT = null;
const resetKeys = { schwab: false, plaid: false };
const hasKeys = (k) => (k === 'schwab' ? S.setup.schwabKeys : S.setup.plaidKeys) && !resetKeys[k];
const CHAIN_LABEL = { evm: 'Ethereum-style', solana: 'Solana', bitcoin: 'Bitcoin', zcash: 'Zcash', 'zcash-shielded': 'Zcash (shielded)' };
const KIND_LABEL = { schwab: 'Schwab', plaid: 'Through Plaid', wallet: 'Crypto wallet', manual: 'Typed in' };

const sources = () => (S && S.sources) || [];
const hidden = () => (S && S.prefs.hidden) || [];
// What decides which tokens count toward the total (see Calc.pricing).
const pview = () => ({ hidden: hidden(), include: (S && S.prefs.include) || [], liq: (S && S.prices.liq) || null, px: (S && S.prices.px) || null });
const PX = () => (S && S.prices.px) || {};
const totals = () => Calc.totals(sources(), PX(), pview());

/* ---------- history ---------- */
function actual() {
  const T = totals().total;
  const out = Object.entries(S.snaps || {}).map(([d, s]) => [Calc.pday(d), s.total]).sort((a, b) => a[0] - b[0]);
  if (sources().length) {
    const td = Calc.pday(Calc.day(new Date()));
    const i = out.findIndex((p) => p[0] === td);
    if (i >= 0) out[i] = [Date.now(), T]; else out.push([Date.now(), T]);
  }
  return out;
}
// Today's holdings at past prices, plus estimated past bank balances where Plaid gave history.
function estimate() {
  const hist = S.hist || {}, px = PX();
  const crypto = Calc.cryptoHoldings(sources(), px, pview()).filter((h) => !h.hidden && h.cg && !h.noqty && hist[h.cg] && hist[h.cg].length > 10);
  const bf = S.backfill || {};
  const bfAccounts = [];
  for (const s of sources()) for (const a of s.accounts || []) if (!a.excluded && bf[a.id] && bf[a.id].length) bfAccounts.push({ a, series: new Map(bf[a.id]) });
  if (!crypto.length && !bfAccounts.length) return [];
  const T = totals();
  const movingCrypto = crypto.reduce((t, h) => t + h.usd, 0);
  const movingBank = bfAccounts.reduce((t, x) => t + Calc.accountValue(x.a, px, pview()), 0);
  const fixed = T.total - movingCrypto - movingBank;
  const out = [];
  for (let i = 365; i >= 1; i--) {
    const t = Date.now() - i * 864e5, d = Calc.day(new Date(t));
    // Only estimate a day when every moving part has real data for it, so no flat made-up stretch appears.
    let v = fixed, ok = true;
    for (const h of crypto) {
      const series = hist[h.cg]; let p = null;
      if (series[0][0] > t + 864e5 / 2) { ok = false; break; }
      for (let j = series.length - 1; j >= 0; j--) if (series[j][0] <= t + 864e5 / 2) { p = series[j][1]; break; }
      v += p * h.qty;
    }
    if (ok) for (const x of bfAccounts) { const b = x.series.get(d); if (b == null) { ok = false; break; } v += b; }
    if (ok) out.push([Calc.pday(d), v]);
  }
  return out;
}
const valueAt = (A, t) => { let b = null; for (const p of A) { if (p[0] <= t) b = p; else break; } return b ? b[1] : null; };

/* ---------- small drawing helpers ---------- */
// Writes HTML only when it changed, so a refresh doesn't close an open list, lose a hover or move the page.
const drawn = new WeakMap();
const put = (el, html) => { if (el && drawn.get(el) !== html) { drawn.set(el, html); el.innerHTML = html; } };
const ICON = {
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3l10 18H2L12 3z"/><path d="M12 10v5M12 18v.5"/></svg>',
  crit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 7v6M12 16.5v.5"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  sync: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 11a8 8 0 10-2.3 5.7M20 5v6h-6"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>'
};
const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
// Open expanders, by a stable id. Kept here, never read back from the page, so a refresh can't close one.
const open = new Set();
let setTab = null, keyEdit = null, riskWin = '1y';
const CAT_COLOR = { invest: 'var(--s1)', retire: 'var(--s2)', cash: 'var(--s3)', crypto: 'var(--s4)' };
const COIN_COLOR = { HYPE: '#0f9d8a', ETH: '#627eea', SOL: '#9945ff', USDC: '#2775ca', USDT: '#26a17b', BTC: '#f7931a', UBTC: '#f7931a', ZEC: '#c99a16', UZEC: '#c99a16', JUP: '#1f9e75', LIGHTER: '#111827', 'LIGHTER-POOL': '#111827', POLYMARKET: '#2e5cff' };
const coinColor = (sym) => COIN_COLOR[sym] || (/^PENDLE/.test(sym) ? '#1b8ad4' : /^HL/.test(sym) ? '#0f9d8a' : '#6b7280');
const badge = (sym) => esc(String(sym).replace(/^PENDLE-/, 'P·').replace(/^LIGHTER-POOL$/, 'LLP').replace(/^LIGHTER$/, 'LT').replace(/^POLYMARKET$/, 'PM').slice(0, 4));
const SRC_MONO = (s) => s.kind === 'schwab' ? ['CS', '#00a0df'] : s.kind === 'plaid' ? [s.plaidKind === 'invest' ? 'BR' : 'BK', '#3f6b4f'] : s.kind === 'manual' ? ['+', '#8a93a1']
  : { evm: ['◆', '#6a4ce2'], solana: ['◎', '#9945ff'], bitcoin: ['₿', '#f7931a'], zcash: ['Z', '#c99a16'], 'zcash-shielded': ['Z', '#c99a16'] }[s.chain] || ['◆', '#6a4ce2'];
// $1 and up: two decimals. Below $1: up to four significant digits, no trailing zeros.
const priceStr = (p) => p >= 1 || p === 0 ? usd(p, 2) : '$' + Number(p.toPrecision(4)).toLocaleString('en-US', { maximumFractionDigits: 10 });
// DeFi positions are valued by the venue itself. Readable names in place of internal codes.
const DEFI_NAME = { 'HL-PERPS': 'Hyperliquid perps', 'HL-VAULTS': 'Hyperliquid vaults', LIGHTER: 'Lighter', 'LIGHTER-POOL': 'Lighter pool', POLYMARKET: 'Polymarket', 'PENDLE-PT': 'Pendle PT', 'PENDLE-YT': 'Pendle YT', 'PENDLE-LP': 'Pendle LP' };
const COIN_NAME = { HYPE: 'Hyperliquid', ETH: 'Ether', USDC: 'USD Coin', USDT: 'Tether', SOL: 'Solana', BTC: 'Bitcoin', ZEC: 'Zcash', UBTC: 'Bitcoin on Hyperliquid', UETH: 'Ether on Hyperliquid', USOL: 'Solana on Hyperliquid', UZEC: 'Zcash on Hyperliquid' };
const timeStr = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const nwHtml = (n) => { const [a, b] = Math.abs(n).toFixed(2).split('.'); return (n < 0 ? '−' : '') + '$' + Number(a).toLocaleString('en-US') + '<span class="cents">.' + b + '</span>'; };
const niceStep = (raw) => { if (!(raw > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p; return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p; };
const shortK = (n) => Math.abs(n) >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : Math.abs(n) >= 1e5 ? '$' + Math.round(n / 1e3) + 'k' : Math.abs(n) >= 1e3 ? '$' + (n / 1e3).toFixed(1) + 'k' : '$' + Math.round(n);

/* ---------- plain words for a failed read ---------- */
// The main process writes "Not read: Lighter (HTTP 403), Polymarket (timed out)". People see plain words; the
// technical line stays behind Details and in a tooltip.
function parseWarn(w) {
  const t = String(w || '').replace(/^Not read:\s*/, ''), out = [];
  let depth = 0, cur = '';
  for (const c of t) { if (c === '(') depth++; if (c === ')') depth--; if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += c; }
  if (cur.trim()) out.push(cur.trim());
  return out.map((x) => { const m = x.match(/^(.*?)\s*\((.*)\)$/); return m ? { name: m[1], why: m[2] } : { name: x, why: '' }; });
}
const whyWords = (why) => /HTTP 429/.test(why) ? 'asked the app to slow down' : /HTTP 5\d\d/.test(why) ? 'had a problem on its side' : /HTTP 4\d\d/.test(why) ? 'turned the request away' : /timed out/.test(why) ? 'took too long to answer' : /no connection/.test(why) ? 'couldn\u2019t be reached' : /blocked/.test(why) ? 'was stopped by the app\u2019s safety list' : /unexpected/.test(why) ? 'sent an answer the app couldn\u2019t read' : 'didn\u2019t answer';
function plainWarn(w) {
  const P = parseWarn(w);
  if (!P.length) return '';
  if (P.length === 1) return `${P[0].name} ${whyWords(P[0].why)}, so that part is missing.`;
  return P.map((p) => p.name).join(', ').replace(/, ([^,]*)$/, ' and $1') + ' couldn\u2019t be read, so those parts are missing.';
}

/* ---------- what needs attention ---------- */
// One list, used by the banners, the Accounts badge and the sidebar.
function attention() {
  const out = [];
  for (const s of sources()) {
    const st = S.status[s.id] || {};
    if (s.kind === 'schwab') {
      if (st.needsLogin) out.push({ id: s.id, tone: 'crit', title: 'Schwab needs you to sign in again.', text: 'Schwab balances are from ' + ago(s.syncedAt) + ' and won\u2019t update until you do.', btn: `<button class="btn pri" data-act="schwab-signin">Sign in to Schwab</button>` });
      else if (s.signInDue && s.signInDue - Date.now() < 36 * 3600e3) out.push({ id: s.id, tone: 'warn', title: 'Your Schwab sign-in ends ' + dateStr(s.signInDue) + '.', text: 'Sign in again to keep it syncing.', btn: `<button class="btn" data-act="schwab-signin">Sign in to Schwab</button>` });
    } else if (s.kind === 'wallet') {
      if (st.partial) out.push({ id: s.id, tone: 'warn', title: 'Part of ' + esc(s.name) + ' couldn\u2019t be read.', text: esc(plainWarn(st.warn) || 'Some of it is missing.') + ' Net worth may be low until it reads in full.', btn: `<button class="btn" data-sync="${esc(s.id)}">Try again</button>${st.warn ? `<button class="btn ghost" data-xp="det:${esc(s.id)}" aria-expanded="${open.has('det:' + s.id)}">Details</button>` : ''}`,
        details: st.warn ? esc(st.warn) + (st.at ? ' \u00b7 last tried ' + esc(timeStr(st.at)) : '') + '. History isn\u2019t saved until every part reads, so the chart has no dip from a missing part.' : '' });
      else if (st.stale) out.push({ id: s.id, tone: 'warn', title: esc(s.name) + ': ' + esc(st.stale.names.join(', ')) + ' not updated.', text: 'Showing the value from ' + esc(ago(st.stale.at)) + '.', btn: `<button class="btn" data-sync="${esc(s.id)}">Try again</button>` });
      if (st.mismatch) out.push({ id: s.id, tone: 'warn', title: esc(s.name) + ': ' + esc(st.mismatch) + ' from what the app lists.', text: 'Check the Hyperliquid rows in Holdings.', btn: '' });
    } else if (s.kind === 'plaid' && st.needsLogin) out.push({ id: s.id, tone: 'crit', title: esc(s.name) + ' needs you to reconnect.', text: 'Its balances won\u2019t update until you do.', btn: `<button class="btn pri" data-act="plaid-reconnect" data-id="${esc(s.id)}">Reconnect</button>` });
  }
  return out;
}

function alerts() {
  const A = attention(), list = [];
  if (S.demo) list.push({ tone: 'info', title: 'Demo mode.', text: 'These accounts are made up.', btn: '' });
  list.push(...A);
  put($('#alerts'), list.map((a) => `<div class="banner ${a.tone}">${ICON[a.tone]}<span class="txt"><b>${a.title}</b> ${a.text}${a.details && open.has('det:' + a.id) ? `<span class="details">${a.details}</span>` : ''}</span>${a.btn ? `<span class="bacts">${a.btn}</span>` : ''}</div>`).join(''));
  const ids = new Set(A.filter((a) => a.tone !== 'info').map((a) => a.id));
  const nb = $('#navbadge'); nb.hidden = !ids.size; nb.textContent = ids.size || '';
  const last = Math.max(0, ...sources().map((s) => s.syncedAt || 0));
  const busy = sources().some((s) => (S.status[s.id] || {}).busy);
  put($('#sidehealth'), !sources().length ? '<span class="faint">No accounts yet</span>'
    : ids.size ? `<span class="dot ${A.some((a) => a.tone === 'crit') ? 'crit' : 'warn'}"></span>${ids.size} ${ids.size === 1 ? 'account needs' : 'accounts need'} attention`
      : `<span class="dot"></span>${busy ? 'Syncing\u2026' : 'All accounts synced'}${last ? `<br><span class="faint">Last sync ${esc(timeStr(last))}</span>` : ''}`);
}

/* ---------- views ---------- */
const TITLES = { overview: 'Overview', accounts: 'Accounts', holdings: 'Holdings', risk: 'Risk' };
function show(v) {
  view = v;
  closeMenu();
  document.querySelectorAll('.view').forEach((s) => s.classList.toggle('on', s.id === 'v-' + v));
  document.querySelectorAll('.nav [data-view]').forEach((b) => { b.classList.toggle('on', b.dataset.view === v); b.setAttribute('aria-current', b.dataset.view === v ? 'page' : 'false'); });
  $('#ptitle').textContent = TITLES[v];
  // Sync and Add account on Overview and Accounts; the window control on Risk; the cog everywhere.
  const acts = v === 'overview' || v === 'accounts';
  $('#addBtn').hidden = !acts; $('#riskWin').hidden = v !== 'risk';
  render();
  document.querySelector('.main').scrollTop = 0; window.scrollTo(0, 0);
}

/* ---------- render ---------- */
function render() {
  if (!S) return;
  alerts();
  footer();
  const T = totals();
  const empty = !sources().length;
  $('#ovEmpty').hidden = !empty; $('#ovMain').hidden = empty;
  $('#syncAll').hidden = empty || !(view === 'overview' || view === 'accounts');
  $('.headacts .vr').hidden = $('#addBtn').hidden && $('#riskWin').hidden;
  if (empty) renderEmpty();
  else if (view === 'overview') renderOverview(T);
  if (view === 'accounts') renderAccounts(T);
  if (view === 'holdings') renderHoldings(T);
  if (view === 'risk') renderRisk();
  if (setTab) renderSettings();
  keepMenu();
}

// A redraw can replace the button an open ⋯ menu belongs to. The menu stays open and follows the new button, so a
// sync or the minute's refresh never closes it (only a click elsewhere, Esc, scrolling or resizing does).
// Its contents are rebuilt from the new state too (for example Sync now is greyed out while a sync runs), keeping
// keyboard focus on the same item.
function keepMenu() {
  const m = $('#menu');
  if (m.hidden || !menuFor) return;
  if (!document.contains(menuFor)) {
    const d = menuFor.dataset;
    const sel = d.hmenu ? `[data-hmenu="${CSS.escape(d.hmenu)}"]` : `[data-menu="${CSS.escape(d.menu || '')}"]` + (d.acc ? `[data-acc="${CSS.escape(d.acc)}"]` : ':not([data-acc])');
    const nb = document.querySelector(sel);
    if (!nb) return closeMenu();
    menuFor = nb;
  }
  const h = menuHtml(menuFor);
  if (!h) return closeMenu();
  if (h === drawn.get(m)) return;
  // Don't rebuild while a choice is open in the Counts as list; it is redrawn on the next refresh.
  if (document.activeElement && document.activeElement.tagName === 'SELECT' && m.contains(document.activeElement)) return;
  // Focus goes back to the same item, found by what it does (its data attributes), never by its position: a
  // neighbour can be Remove. If that item is now greyed out or gone, focus rests on the menu itself.
  const idOf = (el) => el && el.tagName + ':' + [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => a.name + '=' + a.value).sort().join('&');
  const had = m.contains(document.activeElement), was = had && document.activeElement !== m ? idOf(document.activeElement) : null;
  drawn.set(m, h); m.innerHTML = h;
  if (had) {
    const same = was && [...m.querySelectorAll('.mi, select')].find((el) => idOf(el) === was);
    if (same && !same.disabled) same.focus(); else m.focus();
  }
}

/* ---------- risk ---------- */
// Beta and correlation against the S&P 500 need daily prices for the stocks and funds held and for SPY. The free
// source is Schwab's Market Data API. Until the app has those numbers (S.risk), this view says what it needs.
const RISK_WIN = { '90d': '90 days', '1y': '1 year', '3y': '3 years' };
const betaWords = (b, c) => {
  let t = b < 0.2 ? 'Doesn\u2019t move with the market' : b < 0.8 ? `Moves less than the S&P, about ${b.toFixed(1)}x` : b <= 1.2 ? 'Moves about the same as the S&P' : `Moves about ${b.toFixed(1)}x the S&P`;
  if (b >= 0.2 && c != null) t += c < 0.5 ? ', but often goes its own way' : c >= 0.8 ? ', and follows it closely' : '';
  return t + '.';
};
const corrWords = (r) => r >= 0.8 ? 'move together closely' : r >= 0.5 ? 'usually move together' : r >= 0.2 ? 'sometimes move together' : r > -0.2 ? 'are mostly unrelated' : 'tend to move in opposite directions';
const signed2 = (r) => (r < 0 ? '\u2212' : '') + Math.abs(r).toFixed(2);
function renderRisk() {
  const R = S.risk && S.risk.windows && S.risk.windows[riskWin];
  document.querySelectorAll('#riskWin button').forEach((b) => b.classList.toggle('on', b.dataset.rw === riskWin));
  if (!R) {
    const schwab = sources().some((s) => s.kind === 'schwab');
    return put($('#riskBody'), `<div class="card riskempty"><div class="logo" style="justify-content:center;padding:0 0 14px"><i style="width:44px;height:44px;font-size:22px;border-radius:12px">\u03b2</i></div>
      <h2>Beta and correlation need stock price history</h2>
      <p>This view measures how your money moves with the S&amp;P 500, using daily prices for what you hold. Those prices come free from Schwab's <b>Market Data</b> API.</p>
      <p>${schwab ? 'Add the Market Data product to your Schwab developer app, then sign in to Schwab again from Accounts.' : 'Connect Schwab with both the Accounts and Trading and the Market Data products, and this view fills in.'}</p></div>`);
  }
  if (!(R.points >= 40)) return put($('#riskBody'), `<div class="card riskempty"><h2>Not enough history for this window yet</h2><p>Try a shorter window. This one needs at least 40 price moves.</p></div>`);
  const T = totals(), assets = T.total + T.by.debt, b = R.beta, pos = (x) => Math.max(0, Math.min(100, x / 3 * 100));
  const moving = R.classes.filter((c) => c.beta > 0 && c.share > 0), contrib = moving.map((c) => ({ ...c, part: c.share * c.beta / b }));
  const colorOf = { stocks: 'var(--s1)', crypto: 'var(--s4)', bonds: 'var(--s3)' };
  const crypto = R.classes.find((c) => c.key === 'crypto'), cpart = contrib.find((c) => c.key === 'crypto');
  const hero = `<div class="card pad"><div class="riskhero"><div>
      <div class="lab cap" style="font-size:13px;font-weight:500">Your portfolio's beta <span class="chip">vs S&amp;P 500</span></div>
      <div class="big num">${b.toFixed(2)}</div>
      <p class="explain"><b>Your money moves about ${b.toFixed(1)}x the S&amp;P 500.</b> On a day the S&amp;P drops 1%, your net worth has tended to drop about ${b.toFixed(1)}%, roughly ${esc(usd(assets * b / 100))} today.</p></div>
    <div><div class="scale"><div class="track"></div><div class="mk" style="left:0%"><span style="left:0;transform:none">Cash</span></div><div class="mk" style="left:33.3%"><span>S&amp;P 500 = 1.0</span></div><div class="you" style="left:${pos(b).toFixed(1)}%" title="Your beta ${b.toFixed(2)}"></div>
      <div class="ax" style="left:0;transform:none">0</div><div class="ax" style="left:33.3%">1</div><div class="ax" style="left:66.6%">2</div><div class="ax" style="left:100%;transform:translateX(-100%)">3</div></div>
      <div class="cap" style="margin-top:14px">Where your market swings come from</div>
      <div class="contrib num">${contrib.map((c) => `<i style="width:${(c.part * 100).toFixed(1)}%;background:${colorOf[c.key] || 'var(--s2)'}"></i>`).join('')}</div>
      <div class="cap num legendrow">${contrib.map((c) => `<span><span class="sw" style="background:${colorOf[c.key] || 'var(--s2)'}"></span>${esc(c.label)} ${Math.round(c.part * 100)}%</span>`).join('')}${crypto && cpart ? `<span class="faint">Crypto is ${Math.round(crypto.share * 100)}% of your money but ${Math.round(cpart.part * 100)}% of the swing.</span>` : ''}</div></div></div></div>`;
  const rows = R.classes.map((c) => c.share > 0 ? `<div class="brow"><div><div class="ttl">${esc(c.label)}</div><div class="sub">${Math.round(c.share * 100)}% of assets</div></div><div class="bplot"><span class="ref" style="left:33.3%"></span>${c.beta > 0 ? `<i style="width:${pos(c.beta).toFixed(1)}%"></i>` : ''}</div><div class="r ttl">${c.beta.toFixed(2)}</div><div class="mean cap">${esc(betaWords(c.beta, c.corr))}${riskWin === '3y' && c.key === 'crypto' ? ' Crypto uses 1 year at most.' : ''}</div></div>`
    : `<div class="brow"><div><div class="ttl na">${esc(c.label)}</div><div class="sub">None held</div></div><div class="bplot"><span class="ref" style="left:33.3%"></span></div><div class="r ttl na">\u2013</div><div class="mean cap na">Shows up here if you add ${c.key === 'bonds' ? 'a bond fund' : 'some'}.</div></div>`).join('');
  const L = R.corr.labels, M = R.corr.m;
  let mx = '<div></div>' + L.map((l) => `<div class="lab colh">${esc(l)}</div>`).join('');
  L.forEach((l, i) => {
    mx += `<div class="lab">${esc(l)}</div>`;
    L.forEach((_, j) => {
      if (j > i) { mx += '<div class="c blank"></div>'; return; }
      if (i === j) { mx += '<div class="c self">1.00</div>'; return; }
      const r = M[i][j], col = `color-mix(in oklab, ${r >= 0 ? 'var(--div-pos)' : 'var(--div-neg)'} ${Math.round(Math.abs(r) * 100)}%, var(--div-mid))`;
      mx += `<div class="c" style="background:${col};color:${Math.abs(r) > 0.55 ? '#fff' : 'var(--text)'}" title="${esc(L[i])} and ${esc(l)}: ${signed2(r)}">${signed2(r)}</div>`;
    });
  });
  const si = L.indexOf('Stocks and funds'), ci = L.indexOf('Crypto'), pair = si >= 0 && ci >= 0 ? M[Math.max(si, ci)][Math.min(si, ci)] : null;
  put($('#riskBody'), hero + `<div class="grid2" style="grid-template-columns:minmax(0,1.2fr) minmax(0,1fr)">
    <div class="card pad"><h2 class="h2">Beta by asset class</h2><p class="cap" style="margin:2px 0 14px">How much each part moves when the S&amp;P 500 moves 1%. The dashed line is the S&amp;P itself.</p>
      <div class="betas num"><div class="brow hdr"><div class="cap">Asset class</div><div class="axis"><span style="left:0">0</span><span style="left:33.3%;transform:translateX(-50%)">1 \u00b7 S&amp;P</span><span style="left:66.6%;transform:translateX(-50%)">2</span><span style="right:0">3</span></div><div class="cap r">Beta</div></div>${rows}</div></div>
    <div class="card pad"><h2 class="h2">How they move together</h2><p class="cap" style="margin:2px 0 14px">Correlation of price moves over the past ${esc(RISK_WIN[riskWin])}. 1 means they rise and fall together, 0 means unrelated.</p>
      <div class="matrix" style="grid-template-columns:130px repeat(${L.length},minmax(0,1fr))">${mx}</div>
      <div class="divleg"><span>\u22121 opposite</span><span class="ramp"></span><span>+1 together</span></div>
      ${pair != null ? `<p class="explain" style="margin-top:12px"><b>Crypto and your stocks: ${signed2(pair)}.</b> They ${corrWords(pair)}.</p>` : ''}</div></div>
    <p class="cap foot-note">Based on price moves of what you hold today, measured against the S&amp;P 500 (SPY). It shows how today's mix would have behaved, not your past returns. Past behavior doesn't predict future moves.</p>`);
}

function renderEmpty() {
  put($('#ovEmpty'), `<div class="card empty"><div class="logo"><i>$</i></div><h2>See all your money in one place</h2>
    <p class="muted" style="max-width:520px;margin:0 auto">Connect an account to start your net worth history. Everything stays on this PC, and the app only ever reads balances.</p>
    <div class="tiles">
      <div class="tile"><div class="mono" style="background:#00a0df">CS</div><div class="ttl">Schwab</div><div class="sub">Brokerage and IRA through Schwab's own free API. Weekly sign-in.</div><button class="btn" data-add="schwab">Connect</button></div>
      <div class="tile"><div class="mono" style="background:#3f6b4f">BK</div><div class="ttl">Bank or card</div><div class="sub">Checking, savings and cards through Plaid's free plan.</div><button class="btn" data-add="bank">Connect</button></div>
      <div class="tile"><div class="mono" style="background:#6a4ce2">◆</div><div class="ttl">Crypto wallet</div><div class="sub">Paste a public address. The network is detected for you.</div><button class="btn pri" data-add="wallet">Add wallet</button></div>
    </div></div>`);
}

// The value at a time: saved history where it exists, else the estimate.
function series() {
  const A = actual(), E = estimate(), fa = A.length ? A[0][0] : Infinity;
  let Eb = E.filter((p) => p[0] < fa - 864e5 / 2);
  // The estimate uses today's holdings, so where saved history starts it rarely equals what was saved that day.
  // Scale the whole estimate so its last point meets the first saved one, and the line is continuous.
  if (A.length && Eb.length) {
    const at = valueAt(E, fa + 864e5 / 2) ?? Eb.at(-1)[1];
    const k = at > 0 && A[0][1] > 0 ? A[0][1] / at : 1;
    if (isFinite(k) && k > 0) Eb = Eb.map((p) => [p[0], p[1] * k]);
  }
  return { A, E: Eb, all: [...Eb, ...A].sort((a, b) => a[0] - b[0]) };
}
function rangeStart(all) {
  const now = Date.now(), first = all.length ? all[0][0] : now;
  const t = { '1W': now - 7 * 864e5, '1M': now - 30 * 864e5, '3M': now - 91 * 864e5, YTD: new Date(new Date().getFullYear(), 0, 1).getTime(), '1Y': now - 365 * 864e5, All: first }[range];
  return Math.max(t, first);
}
const RANGE_LABEL = { '1W': 'past week', '1M': 'past month', '3M': 'past 3 months', YTD: 'this year', '1Y': 'past year', All: 'since the start' };

function renderOverview(T) {
  $('#total').innerHTML = nwHtml(T.total);
  const { all } = series(), now = Date.now();
  const t0 = rangeStart(all), v0 = valueAt(all, t0);
  const hd = $('#heroDelta');
  if (v0 == null || all.length < 2 || now - t0 < 864e5 / 2) {
    hd.className = 'delta num';
    put(hd, '<span class="muted" style="font-weight:500">History starts today. Change figures appear after a day of saved data.</span>');
  } else {
    const d = T.total - v0, up = d >= 0;
    hd.className = 'delta num ' + (up ? 'up' : 'down');
    const nominal = { '1W': now - 7 * 864e5, '1M': now - 30 * 864e5, '3M': now - 91 * 864e5, YTD: new Date(new Date().getFullYear(), 0, 1).getTime(), '1Y': now - 365 * 864e5 }[range];
    const since = range === 'All' || !(t0 <= nominal + 864e5) ? 'since ' + new Date(t0).toLocaleDateString([], { month: 'short', day: 'numeric' }) : RANGE_LABEL[range];
    put(hd, `<span>${up ? '▲' : '▼'} ${esc(usd(Math.abs(d)))}</span>${v0 ? `<span class="pill">${esc(pct(d / Math.abs(v0) * 100))}</span>` : ''}<span class="muted" style="font-weight:500">${esc(since)}</span>`);
  }
  const partial = sources().filter((s) => (S.status[s.id] || {}).partial).length;
  put($('#heroChip'), partial ? `<span class="chip warn">Missing part of ${partial} ${partial === 1 ? 'wallet' : 'wallets'}</span>` : S.prices.at && Date.now() - S.prices.at > 3 * 3600e3 ? '<span class="chip warn">Prices not updated since ' + esc(timeStr(S.prices.at)) + '</span>' : '');
  renderKpis(T, all);
  draw();
  // Where it sits
  const cats = Calc.ORDER.filter((k) => k !== 'debt' && T.by[k] > 0), assets = cats.reduce((t, k) => t + T.by[k], 0);
  const sh = Calc.shares(cats.map((k) => T.by[k]));
  $('#assetsTotal').textContent = 'Assets ' + usd(assets);
  put($('#stack'), cats.map((k) => `<i style="width:${(T.by[k] / assets * 100).toFixed(2)}%;background:${CAT_COLOR[k]}" title="${esc(Calc.CATS[k])}"></i>`).join(''));
  put($('#alloc'), cats.map((k, i) => `<span class="sw" style="background:${CAT_COLOR[k]}"></span><span>${esc(Calc.CATS[k])}</span><span class="r">${esc(usd(T.by[k]))}</span><span class="pct">${sh[i] == null ? '' : sh[i] + '%'}</span>`).join('') || '<span class="muted" style="grid-column:1/-1">Nothing counted yet.</span>');
  put($('#owed'), T.by.debt ? `<span class="muted">Owed on cards and loans</span><span>−${esc(usd(T.by.debt))}</span>` : '<span class="muted">No cards or loans connected</span><span></span>');
  // Largest holdings
  const top = allHoldings(T).slice(0, 5);
  put($('#topHold'), top.map((h) => `<li class="row"><div class="mono sm" style="background:${h.color}">${badge(h.sym)}</div><div><div class="ttl one">${esc(h.title)}</div><div class="sub one" title="${esc(h.name)}">${esc(h.name || h.where)}</div></div><div class="r">${esc(usd(h.usd))}</div><div class="r cap">${h.share < 1 ? '<1' : Math.round(h.share)}%</div></li>`).join('') || '<li class="emptyline">Holdings show here once an account syncs.</li>');
}

function renderKpis(T, all) {
  const now = Date.now(), first = all.length ? all[0][0] : Infinity;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  // Today: against the last saved day before today.
  const prior = Object.entries(S.snaps || {}).map(([d, s]) => [Calc.pday(d), s.total]).filter((p) => p[0] < start.getTime()).sort((a, b) => a[0] - b[0]).at(-1);
  const m1 = first <= now - 30 * 864e5 ? valueAt(all, now - 30 * 864e5) : null;
  const jan1 = new Date(new Date().getFullYear(), 0, 1).getTime();
  const yFull = first <= jan1 + 864e5, y0 = isFinite(first) && all.length > 1 ? valueAt(all, yFull ? jan1 : first) : null;
  const kpi = (label, v, base, wait) => {
    if (v == null) return `<div class="kpi"><div class="cap">${esc(label)}</div><div class="v faint">${esc(wait)}</div></div>`;
    const c = v >= 0 ? 'up' : 'down';
    return `<div class="kpi"><div class="cap">${esc(label)}</div><div class="v ${c}">${esc(sgn(v))} <span class="cap ${c}">${base ? esc(pct(v / Math.abs(base) * 100)) : ''}</span></div></div>`;
  };
  put($('#kpis'), kpi('Today', prior ? T.total - prior[1] : null, prior && prior[1], 'Tomorrow')
    + kpi('Past 30 days', m1 == null ? null : T.total - m1, m1, 'After 30 days')
    + kpi(yFull || !isFinite(first) || all.length < 2 ? 'This year' : 'Since ' + new Date(first).toLocaleDateString([], { month: 'short', day: 'numeric' }), y0 == null ? null : T.total - y0, y0, 'Builds up from today'));
}

/* ---------- chart ---------- */
function draw() {
  const svg = $('#chart');
  if (!S || view !== 'overview' || !sources().length) return;
  const W = svg.clientWidth || 860, H = 270;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const now = Date.now(), { A, E, all } = series(), t0 = rangeStart(all);
  const pts = all.filter((p) => p[0] >= t0 - 864e5 / 2);
  const isEst = (p) => E.includes(p);
  const legend = $('#chartLegend');
  if (pts.length < 2) {
    svg.innerHTML = `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="var(--surface-2)"/>
      <circle cx="${W - 64}" cy="${H / 2}" r="6" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/>
      <text x="${W - 80}" y="${H / 2 + 4}" text-anchor="end" class="msg2">Today ${esc(usd(totals().total))}</text>
      <text x="${W / 2 - 60}" y="${H / 2 - 8}" text-anchor="middle" class="msg1">Your history starts today</text>
      <text x="${W / 2 - 60}" y="${H / 2 + 14}" text-anchor="middle" class="msg2">The app saves your net worth once a day. The line fills in from tomorrow.</text>`;
    put(legend, ''); $('#tip').hidden = true; return;
  }
  let lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
  const pad = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad;
  const pl = 0, pr = 56, pt = 10, pb = 26, ts = pts[0][0], te = Math.max(now, pts.at(-1)[0]);
  const x = (t) => pl + (t - ts) / Math.max(1, te - ts) * (W - pl - pr), y = (v) => pt + (hi - v) / (hi - lo) * (H - pt - pb);
  const line = (s) => s.map((p, k) => (k ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1)).join('');
  const est = pts.filter(isEst), saved = pts.filter((p) => !isEst(p));
  let g = '<defs><linearGradient id="ga" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".22"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>';
  const step = niceStep((hi - lo) / 4);
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) g += `<line x1="0" x2="${W - pr}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="var(--grid)"/><text x="${W - pr + 8}" y="${(y(t) + 4).toFixed(1)}">${esc(shortK(t))}</text>`;
  for (const f of [0, 1 / 3, 2 / 3, 1]) { const t = ts + (te - ts) * f; g += `<text x="${x(t).toFixed(1)}" y="${H - 6}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}">${esc(new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }))}</text>`; }
  if (est.length > 1) {
    const join = saved.length ? [...est, saved[0]] : est;
    const xe = x(join.at(-1)[0]);
    g += `<rect x="0" y="${pt}" width="${xe.toFixed(1)}" height="${H - pt - pb}" fill="var(--surface-2)" opacity=".7"/>`;
    if (xe > 80) g += `<text x="8" y="${pt + 16}" class="estlab">Estimated</text>`;
    g += `<path d="${line(join)}" fill="none" stroke="var(--est)" stroke-width="2" stroke-dasharray="4 4" stroke-linecap="round"/>`;
  }
  if (saved.length > 1) g += `<path d="${line(saved)}L${x(saved.at(-1)[0]).toFixed(1)} ${H - pb}L${x(saved[0][0]).toFixed(1)} ${H - pb}Z" fill="url(#ga)"/><path d="${line(saved)}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  const last = pts.at(-1);
  g += `<circle cx="${x(last[0]).toFixed(1)}" cy="${y(last[1]).toFixed(1)}" r="4.5" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/>`;
  const tip = $('#tip');
  if (hoverT != null) {
    let p = pts[0]; for (const q of pts) if (Math.abs(q[0] - hoverT) < Math.abs(p[0] - hoverT)) p = q;
    const px = x(p[0]), py = y(p[1]), d = p[1] - pts[0][1];
    g += `<line x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${pt}" y2="${H - pb}" stroke="var(--text-3)" stroke-dasharray="2 3"/><circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5" fill="var(--surface)" stroke="var(--accent)" stroke-width="2"/>`;
    tip.hidden = false;
    tip.innerHTML = `<span class="cap">${esc(new Date(p[0]).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}${isEst(p) ? ' · estimated' : ''}</span><b class="num">${esc(usd(p[1]))}</b><span class="cap num ${d >= 0 ? 'up' : 'down'}">${esc(sgn(d))} since ${esc(new Date(pts[0][0]).toLocaleDateString([], { month: 'short', day: 'numeric' }))}</span>`;
    tip.style.left = Math.max(0, Math.min(px + 12, W - 200)) + 'px'; tip.style.top = Math.max(0, py - 80) + 'px';
  } else tip.hidden = true;
  svg.innerHTML = g;
  put(legend, (saved.length > 1 ? '<span><i></i>Saved daily</span>' : '') + (est.length > 1 ? '<span><i class="est"></i>Estimated from today\u2019s holdings at past prices' + (Object.keys(S.backfill || {}).length ? ' and past bank balances' : '') + '</span>' : ''));
  svg.onmousemove = (e) => { const r = svg.getBoundingClientRect(); hoverT = ts + Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width - pr))) * (te - ts); draw(); };
  svg.onmouseleave = () => { hoverT = null; draw(); };
}
new ResizeObserver(() => draw()).observe($('#chart'));

/* ---------- holdings ---------- */
// Stocks, funds, cash, coins and DeFi positions in one list, largest first. Each row says where it is held as
// "account · place"; a holding kept in more than one place has one child row for each.
function allHoldings(T) {
  const px = PX(), ch = S.prices.ch || {}, NW = T.total || 1, v = pview();
  const kids = {}, defi = new Set();
  for (const s of sources()) for (const a of s.accounts || []) {
    if (a.excluded) continue;
    for (const h of a.holdings || []) {
      if (h.kind === 'security') (kids['s:' + String(h.sym || h.name || '?')] ||= []).push({ label: a.name, where: s.name + ' \u00b7 ' + a.name, qty: h.sym === 'Cash' ? null : h.qty, usd: Number(h.usd) || 0 });
      else if (h.kind === 'crypto' && Calc.counts(h, v)) {
        const sym = String(h.sym || '?').toUpperCase(), isDefi = !!(h.usdRow || h.qty == null);
        if (isDefi) defi.add(sym);
        (kids['c:' + sym] ||= []).push({ label: h.name || h.sym, where: s.name + ' \u00b7 ' + (h.chain || (isDefi ? 'DeFi' : '')), qty: h.qty, usd: Calc.holdingUsd(h, px, v) });
      }
    }
  }
  const sec = Calc.securityHoldings(sources()).map((h) => ({ id: 's:' + h.sym, type: 'sec', sym: h.sym, name: h.sym === 'Cash' ? 'Cash and money market' : h.name, qty: h.sym === 'Cash' ? null : h.qty, price: h.sym === 'Cash' || !h.qty ? null : h.usd / h.qty, ch: null, usd: h.usd, tag: h.sym === 'Cash' ? 'Cash' : 'Fund or stock', color: h.sym === 'Cash' ? '#5b6472' : '#1a1f2b' }));
  const cr = Calc.cryptoHoldings(sources(), px, v).filter((h) => !h.hidden).map((h) => {
    const p = h.cg && px[h.cg], isDefi = defi.has(h.sym);
    const title = isDefi ? DEFI_NAME[h.sym] || h.sym : h.sym;
    const name = isDefi ? (h.name && h.name !== h.sym ? h.name : '') : COIN_NAME[h.sym] || (h.name && h.name !== h.sym ? h.name : '');
    return { id: 'c:' + h.sym, type: 'crypto', sym: h.sym, title, name, qty: h.noqty ? null : h.qty, price: isDefi ? null : p || (h.qty && !h.noqty ? h.usd / h.qty : null), ch: !isDefi && h.cg ? ch[h.cg] : null, usd: h.usd, tag: isDefi ? 'DeFi' : 'Crypto', color: coinColor(h.sym), hideKey: h.sym };
  });
  return [...sec, ...cr].map((h) => {
    const k = kids[h.id] || [];
    return { ...h, title: h.title || h.sym, kids: k.length > 1 ? k.sort((a, b) => b.usd - a.usd) : null, where: k.length === 1 ? k[0].where : k.length ? k.length + ' places' : '', share: h.usd / NW * 100 };
  }).sort((a, b) => b.usd - a.usd);
}

function renderHoldings(T) {
  document.querySelectorAll('#hfilter button').forEach((b) => b.classList.toggle('on', b.dataset.f === hfilter));
  const rows = allHoldings(T).filter((h) => hfilter === 'all' || h.type === hfilter);
  const fmtPrice = (p) => p == null ? '<span class="faint">–</span>' : esc(priceStr(p));
  const chg = (r) => r == null || !isFinite(r) ? '<span class="faint">–</span>' : `<span class="${r > 0 ? 'up' : r < 0 ? 'down' : 'muted'}">${esc(pct(r))}</span>`;
  const dash = '<span class="faint">–</span>';
  put($('#holdTable'), rows.map((h) => {
    const o = h.kids && open.has(h.id);
    return `<tr class="${h.kids ? 'par' + (o ? ' open' : '') : ''}"${h.kids ? ` data-xp="${esc(h.id)}" aria-expanded="${o}" tabindex="0"` : ''}><td><div class="hcell">${h.kids ? `<span class="chev" aria-hidden="true">${CHEV}</span>` : '<span class="chevgap"></span>'}<div class="mono" style="background:${h.color}">${badge(h.sym)}</div><div class="hname"><div class="ttl">${esc(h.title)}<span class="tag">${esc(h.tag)}</span></div>${h.name ? `<div class="sub one" title="${esc(h.name)}">${esc(h.name)}</div>` : ''}</div></div></td>
    <td class="muted one" title="${esc(h.where)}">${esc(h.where)}</td><td class="r">${h.qty == null ? dash : esc(qtyf(h.qty))}</td><td class="r">${fmtPrice(h.price)}</td><td class="r">${chg(h.ch)}</td>
    <td class="r" style="font-weight:600">${esc(usd(h.usd))}</td><td><div class="sharebar"><div class="bar"><i style="width:${Math.min(100, Math.max(0, h.share)).toFixed(1)}%"></i></div><span class="cap">${h.share < 1 ? '<1' : Math.round(h.share)}%</span></div></td>
    <td class="r">${h.hideKey ? `<button class="iconbtn" data-hmenu="${esc(h.hideKey)}" aria-label="More actions for ${esc(h.title)}" aria-haspopup="menu">${ICON.more}</button>` : ''}</td></tr>`
      + (o ? h.kids.map((k) => `<tr class="kid"><td class="one" title="${esc(k.label)}">${esc(k.label)}</td><td class="muted one" title="${esc(k.where)}">${esc(k.where)}</td><td class="r">${k.qty == null ? dash : esc(qtyf(k.qty))}</td><td></td><td></td><td class="r">${esc(usd(k.usd))}</td><td></td><td></td></tr>`).join('') : '');
  }).join('')
    || `<tr><td colspan="8" class="muted">${hfilter === 'sec' ? 'Connect Schwab or another brokerage to see stocks and funds here.' : hfilter === 'crypto' ? 'Add a crypto wallet to see tokens here.' : 'Holdings show here once an account syncs.'}</td></tr>`);
  $('#pxnote').textContent = S.prices.err ? S.prices.err : S.prices.at ? 'Coin prices from CoinGecko, updated ' + timeStr(S.prices.at) : '';
  put($('#srcnote'), sourceNote());
  renderNotCounted();
}

// Tokens with no reliable price (airdrops, thinly traded coins) count as $0. Listed with the reason, never with a
// link or an action beyond counting or hiding it, since airdropped tokens are a common scam lure. Open or closed is
// kept in memory, so a refresh never closes it.
function renderNotCounted() {
  const U = Calc.unpricedHoldings(sources(), PX(), pview()), H = hidden();
  if (!U.length && !H.length) return put($('#unpriced'), '');
  const counted = U.filter((u) => u.included).length;
  const acct = {};
  for (const s of sources()) for (const a of s.accounts || []) for (const h of a.holdings || []) acct[Calc.holdKey(h)] = s.name;
  const rows = U.map((u) => `<tr><td><div class="ttl">${esc(u.sym)}</div><div class="sub">${esc(u.name && u.name !== u.sym ? u.name : '')}</div></td><td class="muted one" title="${esc([acct[u.key], u.chain].filter(Boolean).join(' \u00b7 '))}">${esc([acct[u.key], u.chain].filter(Boolean).join(' \u00b7 '))}</td><td class="r">${esc(u.qty == null ? '–' : qtyf(u.qty))}</td><td class="muted">${esc(u.reason)}</td><td class="r">${u.included ? `<span class="cap">Counted at ${esc(usd(u.usd))}</span> <button class="btn sm ghost" data-exclude="${esc(u.key)}">Stop counting</button>` : `<button class="btn sm ghost" data-include="${esc(u.key)}">Count it anyway</button><button class="btn sm ghost" data-hide="${esc(String(u.sym).toUpperCase())}">Hide</button>`}</td></tr>`).join('')
    + H.map((sym) => `<tr><td><div class="ttl">${esc(sym)}</div><div class="sub">Hidden by you</div></td><td></td><td></td><td class="muted">Left out of totals and lists</td><td class="r"><button class="btn sm ghost" data-show="${esc(sym)}">Show</button></td></tr>`).join('');
  put($('#unpriced'), `<div class="card xp${open.has('unp') ? ' open' : ''}" id="unp"><button class="xhead" data-xp="unp" aria-expanded="${open.has('unp')}"><span class="chev" aria-hidden="true">${CHEV}</span><b>${U.length} ${U.length === 1 ? 'token' : 'tokens'} not counted</b><span class="cap">${counted ? 'No reliable market price. You chose to count ' + counted + '; the rest count as $0.' : 'No reliable market price, so each counts as $0.'}</span><span class="cap" style="margin-left:auto">Hidden: ${H.length || 'none'}</span></button>
    <div class="xbody"><table class="num"><thead><tr><th>Token</th><th>Held in</th><th class="r">Amount</th><th>Why</th><th></th></tr></thead><tbody>${rows}</tbody></table><p class="cap" style="margin:8px 12px 0">Never trade, swap or \u201cclaim\u201d a token you don't recognize. Airdropped tokens are a common way to steal crypto.</p></div></div>`);
}

// Where each kind of value comes from, and when it was last read.
function sourceNote() {
  const W = sources().filter((s) => s.kind === 'wallet');
  if (!W.length) return '';
  const has = (re) => W.some((s) => ((s.accounts[0] || {}).holdings || []).some((h) => re.test(String(h.key || ''))));
  const own = [has(/^hl:/) && 'Hyperliquid', has(/^pendle:/) && 'Pendle', has(/^lighter:/) && 'Lighter', has(/^poly:/) && 'Polymarket'].filter(Boolean);
  const last = Math.max(0, ...W.map((s) => s.syncedAt || 0));
  return esc((own.length ? own.join(', ').replace(/, ([^,]*)$/, ' and $1') + ' positions are valued by ' + (own.length === 1 ? 'that service' : 'each service') + ' itself, so they can differ a little from other trackers. ' : '') + (last ? 'Wallets last read at ' + timeStr(last) + '.' : ''));
}

/* ---------- accounts ---------- */
function statusLine(s) {
  const st = S.status[s.id] || {};
  const L = (k, t, sub) => `<div class="statusline ${k}">${k === 'busy' ? ICON.sync : ICON[k] || ''}<span>${t}${sub ? `<span class="sub">${sub}</span>` : ''}</span></div>`;
  if (st.busy || busyUi[s.id]) return L('busy', 'Syncing\u2026');
  if (st.needsLogin) return L('crit', (s.kind === 'schwab' ? 'Sign-in needed' : 'Reconnect needed') + '. Last synced ' + esc(ago(s.syncedAt)));
  if (st.err) return L('crit', esc(st.err), s.syncedAt ? 'Last good sync ' + esc(ago(s.syncedAt)) : '');
  if (s.kind === 'manual') { const t = s.accounts[0] && s.accounts[0].updatedAt; const old = t && Date.now() - t > 35 * 864e5; return L(old ? 'warn' : 'ok', 'Typed in ' + esc(ago(t)), old ? 'Worth updating' : ''); }
  if (st.partial || st.warn) return `<div title="${esc(st.warn || '')}">` + L('warn', 'Synced ' + esc(ago(s.syncedAt)), esc(plainWarn(st.warn) || 'Part of it couldn\u2019t be read.')) + '</div>';
  return L('ok', 'Synced ' + esc(ago(s.syncedAt)) + (s.kind === 'schwab' && s.signInDue ? ' · sign-in good until ' + esc(dateStr(s.signInDue)) : ''));
}

function renderAccounts(T) {
  const L = sources(), px = PX();
  if (!L.length) { put($('#accCard'), '<div class="accempty">No accounts yet. Press Add account to connect Schwab, a bank or a crypto wallet.</div>'); $('#accNote').textContent = ''; return; }
  const more = (src, acc) => `<button class="iconbtn" data-menu="${esc(src)}"${acc ? ` data-acc="${esc(acc)}"` : ''} aria-label="More actions" aria-haspopup="menu">${ICON.more}</button>`;
  const row = (s, mono, title, sub, status, val, menu, off) => `<li class="row${off ? ' off' : ''}"><div class="mono" style="background:${mono[1]}">${esc(mono[0])}</div><div><div class="ttl">${esc(title)}</div><div class="sub">${sub}</div></div><div class="stcol">${status}</div><div class="r" style="font-weight:600">${esc(val)}</div>${menu}</li>`;
  const group = (name, total, rows) => `<div class="inst"><span>${esc(name)}</span><span class="num">${esc(usd(total))}</span></div><ul class="list acclist num">${rows.join('')}</ul>`;
  let h = '';
  for (const s of L.filter((x) => x.kind === 'schwab' || x.kind === 'plaid')) {
    const rows = (s.accounts || []).map((a) => { const v = Calc.accountValue(a, px, pview()); return row(s, SRC_MONO(s), a.name, esc(Calc.CATS[a.cat] || '') + (a.last ? ' · ••' + esc(a.last) : '') + (a.excluded ? ' · left out of totals' : ''), statusLine(s), a.cat === 'debt' ? '−' + usd(v) : usd(v), more(s.id, a.id), a.excluded); });
    if (!rows.length) rows.push(row(s, SRC_MONO(s), s.name, 'No accounts read yet', statusLine(s), '', more(s.id)));
    h += group(s.name, T.src[s.id] || 0, rows);
  }
  const W = L.filter((x) => x.kind === 'wallet');
  if (W.length) h += group('Crypto wallets', W.reduce((t, s) => t + (T.src[s.id] || 0), 0), W.map((s) => row(s, SRC_MONO(s), s.name, esc(CHAIN_LABEL[s.chain] || '') + (s.chain === 'zcash-shielded' ? '' : ' · ' + esc(shortAddr(s.addr))), statusLine(s), usd(T.src[s.id] || 0), more(s.id))));
  const M = L.filter((x) => x.kind === 'manual');
  if (M.length) h += group('Typed in', M.reduce((t, s) => t + (T.src[s.id] || 0), 0), M.map((s) => { const a = s.accounts[0] || {}; return row(s, SRC_MONO(s), s.name, esc(Calc.CATS[a.cat] || ''), statusLine(s), a.cat === 'debt' ? '−' + usd(T.src[s.id] || 0) : usd(T.src[s.id] || 0), more(s.id)); }));
  put($('#accCard'), h);
  put($('#accNote'), sourceNote());
}

/* ---------- the ⋯ menu ---------- */
let menuFor = null;
function menuHtml(btn) {
  if (btn.dataset.hmenu) { const sym = btn.dataset.hmenu; return `<div class="mh">${esc(DEFI_NAME[sym] || sym)}</div><button class="mi" role="menuitem" data-hide="${esc(sym)}">Hide from totals and lists</button>`; }
  const s = sources().find((x) => x.id === btn.dataset.menu); if (!s) return '';
  const a = btn.dataset.acc ? (s.accounts || []).find((x) => x.id === btn.dataset.acc) : null;
  const st = S.status[s.id] || {};
  const mi = (attrs, t, cls = '') => `<button class="mi ${cls}" role="menuitem" ${attrs}>${t}</button>`;
  const catSel = (acc) => `<div class="mrow"><span>Counts as</span><select class="small" data-cat="${esc(acc.id)}" data-src="${esc(s.id)}" aria-label="Counts as">${Calc.ORDER.map((k) => `<option value="${k}"${acc.cat === k ? ' selected' : ''}>${Calc.CATS[k]}</option>`).join('')}</select></div>`;
  let h = '';
  if (a) h += `<div class="mh">${esc(a.name)}</div>` + catSel(a) + mi(`data-excl="${esc(a.id)}" data-src="${esc(s.id)}"`, a.excluded ? 'Count it in totals' : 'Leave out of totals') + '<div class="msep"></div><div class="mh">' + esc(s.name) + '</div>';
  if (s.kind === 'manual' && s.accounts[0]) h += catSel(s.accounts[0]);
  if (s.kind !== 'manual') h += mi(`data-sync="${esc(s.id)}"${st.busy ? ' disabled' : ''}`, 'Sync now');
  if (s.kind === 'schwab') h += mi('data-act="schwab-signin"', 'Sign in again');
  if (s.kind === 'plaid') h += mi(`data-act="plaid-reconnect" data-id="${esc(s.id)}"`, 'Reconnect');
  if (s.kind === 'manual') h += mi(`data-edit="${esc(s.id)}"`, 'Update balance');
  if (s.kind === 'wallet') h += mi(`data-edit="${esc(s.id)}"`, s.chain === 'zcash-shielded' ? 'Update amount' : 'Rename');
  h += '<div class="msep"></div>' + mi(`data-del="${esc(s.id)}"`, confirmDel === s.id ? 'Press again to remove' : s.kind === 'wallet' || s.kind === 'manual' ? 'Remove' : 'Remove connection', 'danger');
  return h;
}
function placeMenu(btn) {
  const m = $('#menu'), r = btn.getBoundingClientRect(), mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8)) + 'px';
  m.style.top = (r.bottom + 4 + mh > innerHeight - 8 ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
}
function openMenu(btn) {
  const h = menuHtml(btn); if (!h) return;
  const m = $('#menu'); drawn.set(m, h); m.innerHTML = h; m.hidden = false; menuFor = btn;
  placeMenu(btn);
  m.querySelector('.mi, select')?.focus();
}
const openHoldMenu = openMenu;
function closeMenu() { const m = $('#menu'); if (!m.hidden) { m.hidden = true; m.innerHTML = ''; drawn.delete(m); if (menuFor && document.contains(menuFor)) menuFor.focus(); menuFor = null; } }

/* ---------- add account ---------- */
const TYPES = [
  ['schwab', 'Schwab', 'Brokerage and retirement', ['CS', '#00a0df']],
  ['bank', 'Bank or credit card', 'Through Plaid', ['BK', '#3f6b4f']],
  ['invest', 'Other brokerage', 'Retirement or investing, through Plaid', ['BR', '#3f6b4f']],
  ['wallet', 'Crypto wallet', 'Public address only', ['◆', '#6a4ce2']],
  ['manual', 'Something else', 'A balance you type in', ['+', '#8a93a1']]
];
function openForm(edit, type) {
  fs = edit ? { edit: edit.id, type: edit.kind === 'manual' ? 'manual' : 'wallet', name: edit.name, addr: edit.addr || '', chain: edit.chain || '', qty: edit.qty ?? '', value: edit.accounts && edit.accounts[0] ? edit.accounts[0].value : '', cat: edit.accounts && edit.accounts[0] ? edit.accounts[0].cat : 'invest' } : { type: type || '', name: '', addr: '', chain: '', qty: '', value: '', cat: 'invest' };
  closeMenu();
  $('#dlg').hidden = false; $('#fMsg').textContent = ''; drawForm();
  (edit ? $('#f-name') : fs.type === 'wallet' ? $('#f-addr') : $('#fTypes .tile'))?.focus();
}
function closeForm() { fs = null; resetKeys.schwab = resetKeys.plaid = false; $('#dlg').hidden = true; $('#addBtn').focus(); }
const msg = (t, bad) => { $('#fMsg').innerHTML = t ? `<span class="${bad ? 'bad' : ''}">${esc(t)}</span>` : ''; };

function keyFields(kind) {
  if (kind === 'schwab') return `
    <ol class="steps">
      <li>Go to <button class="linkbtn" data-help="schwab">developer.schwab.com</button>, create a free developer account, then choose <b>Create App</b>.</li>
      <li>Pick the API product <b>Accounts and Trading Production</b>. Set the callback URL to <b>${esc(S.setup.schwabCallback)}</b> exactly. Any app name works.</li>
      <li>Wait until the app's status reads <b>Ready For Use</b>. Schwab says this takes a few days.</li>
      <li>Paste the app's key and secret here. Then sign in with your normal Schwab login and tick the accounts to share.</li>
    </ol>
    <div class="f"><label for="k-a">App Key</label><input id="k-a" class="mono-in" autocomplete="off" spellcheck="false"></div>
    <div class="f"><label for="k-b">Secret</label><input id="k-b" class="mono-in" type="password" autocomplete="off"></div>
    <div class="f"><label for="k-c">Callback URL (must match your Schwab app)</label><input id="k-c" class="mono-in" value="${esc(S.setup.schwabCallback)}" spellcheck="false"></div>`;
  return `
    <ol class="steps">
      <li>Sign up free at <button class="linkbtn" data-help="plaid">dashboard.plaid.com</button>. Plaid's free Trial plan covers up to 10 bank logins. Plaid checks your identity and asks you to accept its terms.</li>
      <li>Open <button class="linkbtn" data-help="plaidKeys">Developers → Keys</button> and copy your <b>client_id</b> and your <b>Production</b> secret.</li>
      <li>Paste them here, then pick your bank on Plaid's page and sign in there.</li>
    </ol>
    <div class="f"><label for="k-a">client_id</label><input id="k-a" class="mono-in" autocomplete="off" spellcheck="false"></div>
    <div class="f"><label for="k-b">Production secret</label><input id="k-b" class="mono-in" type="password" autocomplete="off"></div>`;
}

const detHtml = (det) => (det.chain ? `<span class="chip ok">\u2713 ${esc(CHAIN_LABEL[det.chain])} address</span>` : '') + esc(det.chain ? String(det.msg).replace(/^[^.]*address\.\s*/, '') : det.msg);
function drawForm() {
  if (!fs) return;
  $('#fTitle').textContent = fs.edit ? 'Edit ' + fs.name : 'Add an account';
  $('#fSub').hidden = !!fs.edit;
  $('#fTypes').hidden = !!fs.edit;
  $('#fTypes').innerHTML = fs.edit ? '' : TYPES.map(([k, t, sub, m], i) => `<button class="tile${fs.type === k ? ' on' : ''}${i === TYPES.length - 1 ? ' wide' : ''}" data-type="${k}" aria-pressed="${fs.type === k}"><div class="mono" style="background:${m[1]}">${esc(m[0])}</div><div><div class="ttl">${esc(t)}</div><div class="sub">${esc(sub)}</div></div></button>`).join('');
  const t = fs.type;
  let h = '', btns = '';
  if (t === 'schwab') {
    if (!hasKeys('schwab')) { h = keyFields('schwab'); btns = `<button class="btn pri" data-go="schwab-keys">Save and sign in</button>`; }
    else if (!fs.browser) { h = `<p class="muted">Sign in with your Schwab login on Schwab's own page, and tick the accounts to share. The app never sees your Schwab password.</p><p class="note">If Schwab's page won't load or loops in the app window, use your web browser instead.</p>`; btns = `<button class="btn" data-go="schwab-browser">Use my web browser</button><button class="btn pri" data-go="schwab-signin">Sign in to Schwab</button>`; }
    else { h = `<ol class="steps"><li>Sign in on the Schwab page that opened in your browser and tick the accounts to share.</li><li>Schwab then sends the browser to <b>${esc((S.setup && S.setup.schwabCallback) || 'https://127.0.0.1:8182')}</b>, which shows an error page. That's expected.</li><li>Copy the whole address from the browser bar and paste it here within a few minutes.</li></ol><div class="f"><label for="f-paste">Address from the browser bar</label><input id="f-paste" class="mono-in" spellcheck="false" autocomplete="off" placeholder="https://127.0.0.1:8182/?code=…"></div>`; btns = `<button class="btn" data-go="schwab-browser">Open Schwab again</button><button class="btn pri" data-go="schwab-paste">Finish sign-in</button>`; }
  } else if (t === 'bank' || t === 'invest') {
    if (!hasKeys('plaid')) { h = keyFields('plaid'); btns = `<button class="btn pri" data-go="plaid-keys">Save and connect</button>`; }
    else { h = `<p class="muted">Pick your ${t === 'bank' ? 'bank or card' : 'brokerage'} on Plaid's page and sign in there. The app never sees your bank password.</p>`; btns = `<button class="btn pri" data-go="plaid-link">Connect</button>`; }
  } else if (t === 'wallet') {
    const det = Calc.detect(fs.addr), chain = fs.chain || det.chain;
    h += `<div class="f"><label for="f-addr">Public wallet address</label><input id="f-addr" class="mono-in" spellcheck="false" autocomplete="off" placeholder="0x…, a Solana address, bc1… or t1…" value="${esc(fs.addr)}"${fs.edit ? ' disabled' : ''}><div class="detect" id="f-det">${detHtml(det)}</div></div>`;
    if (chain === 'zcash-shielded') h += `<div class="f"><label for="f-qty">ZEC in this wallet</label><input id="f-qty" inputmode="decimal" value="${esc(fs.qty)}"></div>`;
    h += `<div class="f"><label for="f-name">Name</label><input id="f-name" placeholder="${esc(chain ? CHAIN_LABEL[chain] + ' wallet' : 'Wallet')}" value="${esc(fs.name)}"></div>`;
    if (!fs.edit) h += `<p class="note">Never paste a seed phrase or private key into any app.</p>`;
    btns = `<button class="btn pri" data-go="wallet">${fs.edit ? 'Save' : 'Add wallet'}</button>`;
  } else if (t === 'manual') {
    h += `<p class="muted" style="margin:0">For anything no service can read, like a shielded account or a house. You update the number yourself.</p>`;
    h += `<div class="f"><label for="f-name">Name</label><input id="f-name" value="${esc(fs.name)}"></div>`;
    if (!fs.edit) h += `<div class="f"><label for="f-cat">Counts as</label><select id="f-cat">${Calc.ORDER.map((k) => `<option value="${k}"${fs.cat === k ? ' selected' : ''}>${Calc.CATS[k]}</option>`).join('')}</select></div>`;
    h += `<div class="f"><label for="f-val">Balance today ($)</label><input id="f-val" inputmode="decimal" value="${esc(fs.value)}"></div>`;
    btns = `<button class="btn pri" data-go="manual">${fs.edit ? 'Save' : 'Add'}</button>`;
  } else h = '<p class="muted" style="margin:0">Pick what you\u2019re adding.</p>';
  $('#fBody').innerHTML = h;
  $('#fBtns').innerHTML = btns;
}

async function run(el, fn) {
  el.disabled = true; msg('Working…');
  try {
    const r = await fn();
    if (r && r.ok === false) { msg(r.msg || 'That didn\'t work.', true); return false; }
    msg(''); return true;
  } catch (e) { msg(e.message || String(e), true); return false; } finally { el.disabled = false; }
}

async function go(what, el) {
  const v = (id) => ($(id) ? $(id).value.trim() : '');
  if (what === 'schwab-keys') {
    if (await run(el, () => api.setKeys({ kind: 'schwab', values: { appKey: v('#k-a'), appSecret: v('#k-b'), callback: v('#k-c') } }))) { resetKeys.schwab = false; S = await api.getState(); drawForm(); go('schwab-signin', $('#fBtns .pri')); }
  } else if (what === 'schwab-signin') {
    msg('Finish signing in on the Schwab window.');
    if (await run(el, () => api.schwabSignIn())) closeForm();
  } else if (what === 'schwab-browser') {
    if (await run(el, () => api.schwabBrowser())) { fs.browser = true; drawForm(); msg('Schwab opened in your browser.'); }
  } else if (what === 'schwab-paste') {
    if (await run(el, () => api.schwabPaste({ url: v('#f-paste') }))) closeForm();
  } else if (what === 'plaid-keys') {
    if (await run(el, () => api.setKeys({ kind: 'plaid', values: { clientId: v('#k-a'), secret: v('#k-b') } }))) { resetKeys.plaid = false; S = await api.getState(); drawForm(); go('plaid-link', $('#fBtns .pri')); }
  } else if (what === 'plaid-link') {
    msg('Finish on the Plaid window.');
    if (await run(el, () => api.plaidLink({ kind: fs.type === 'invest' ? 'invest' : 'bank' }))) closeForm();
  } else if (what === 'wallet') {
    const r = fs.edit ? () => api.updateSource({ id: fs.edit, name: v('#f-name'), qty: $('#f-qty') ? num(v('#f-qty')) : undefined }) : () => api.addWallet({ addr: v('#f-addr'), chain: fs.chain, name: v('#f-name'), qty: $('#f-qty') ? num(v('#f-qty')) : 0 });
    if (await run(el, r)) closeForm();
  } else if (what === 'manual') {
    const val = num(v('#f-val'));
    if (val == null || isNaN(val)) { msg('Type the balance as a number.', true); return; }
    const r = fs.edit ? () => api.updateSource({ id: fs.edit, name: v('#f-name'), value: val }) : () => api.addManual({ name: v('#f-name'), cat: v('#f-cat'), value: val });
    if (await run(el, r)) closeForm();
  }
}

/* ---------- settings sheet ---------- */
// Opened from the cog at the top right of every page (or Ctrl+,). Four tabs; every setting the app has.
let settingsDrawn = '', setReturn = null;
function openSettings(tab) {
  closeMenu();
  if (!setTab) setReturn = document.activeElement;
  setTab = tab || setTab || 'general';
  keyEdit = null; settingsDrawn = '';
  $('#setdlg').hidden = false;
  $('#cogBtn').classList.add('on'); $('#cogBtn').setAttribute('aria-expanded', 'true');
  renderSettings();
  $('#setdlg .sheet').focus();
}
function closeSettings() {
  if (!setTab) return;
  setTab = null; keyEdit = null;
  $('#setdlg').hidden = true;
  $('#cogBtn').classList.remove('on'); $('#cogBtn').setAttribute('aria-expanded', 'false');
  ((setReturn && document.contains(setReturn) && setReturn !== document.body) ? setReturn : $('#cogBtn')).focus();
}
const sw = (id, on, label) => `<button class="tog" role="switch" id="${id}" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}"></button>`;
const srow = (title, sub, right, extra = '') => `<div class="srow"><div class="rt"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</div>${right}${extra}</div>`;
function renderSettings() {
  if (!setTab || !S) return;
  const st = S.setup, theme = S.prefs.theme || 'system';
  const key = JSON.stringify([setTab, keyEdit, st, S.prefs.openAtLogin, theme, S.update, S.version]);
  document.querySelectorAll('#setTabs [data-st]').forEach((b) => { b.classList.toggle('on', b.dataset.st === setTab); b.setAttribute('aria-selected', String(b.dataset.st === setTab)); });
  if (key === settingsDrawn) return; // don't wipe what's being typed
  settingsDrawn = key;
  let h = '';
  if (setTab === 'general') {
    h = `<div class="glabel">Appearance</div><div class="group">${srow('Theme', 'System follows your Windows setting.', `<div class="seg" role="group" aria-label="Theme">${['system', 'light', 'dark'].map((t) => `<button data-theme="${t}" class="${theme === t ? 'on' : ''}" aria-pressed="${theme === t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>`)}</div>
      <div class="glabel">Startup</div><div class="group">${srow('Start with Windows', 'Keeps syncing and saving daily history from the tray.', sw('set-login', S.prefs.openAtLogin, 'Start with Windows'))}</div>
      <div class="glabel">Your data</div><div class="group">${srow('Data folder', 'Accounts, history and encrypted keys, in your Windows user folder.', '<button class="btn sm" data-act="folder">Open folder</button>')}</div>`;
  } else if (setTab === 'keys') {
    const opt = (kind, title, sub, has, state, type = 'password', label = '') => {
      const editing = keyEdit === kind;
      const right = `<span class="${has ? 'chip ok' : 'val'}">${esc(state)}</span>` + (editing ? '' : has ? `<button class="btn sm" data-keyedit="${kind}">Change</button><button class="btn sm ghost" data-clearkey="${kind}">Remove</button>` : `<button class="btn sm" data-keyedit="${kind}">${kind === 'solana' ? 'Change' : 'Add'}</button>`);
      const extra = editing ? `<div class="edit"><input id="set-${kind}" class="mono-in" type="${type}" placeholder="${esc(label)}" autocomplete="off" spellcheck="false"><button class="btn sm pri" data-setkey="${kind}">Save</button><button class="btn sm ghost" data-keyedit="">Cancel</button></div>${kind !== 'solana' ? `<div style="flex-basis:100%"><button class="linkbtn" data-help="${kind}">Get one free</button></div>` : ''}` : '';
      return srow(title, sub, right, extra);
    };
    h = `<div class="glabel">Account services</div><div class="group">
      <div class="srow"><div class="mono" style="background:#00a0df">CS</div><div class="rt"><b>Schwab app</b><span>${st.schwabKeys ? 'Key and secret saved' : 'Not set up yet'} · Callback <code>${esc(st.schwabCallback)}</code></span></div><button class="btn sm" data-act="${st.schwabKeys ? 'schwab-reset' : 'schwab-setup'}">${st.schwabKeys ? 'Replace' : 'Set up'}</button></div>
      <div class="srow"><div class="mono" style="background:#3f6b4f">BK</div><div class="rt"><b>Plaid</b><span>${st.plaidKeys ? 'Client ID and secret saved' : 'Not set up yet'}</span></div><button class="btn sm" data-act="${st.plaidKeys ? 'plaid-reset' : 'plaid-setup'}">${st.plaidKeys ? 'Replace' : 'Set up'}</button></div></div>
      <div class="glabel">Optional</div><div class="group">
      ${opt('alchemy', 'Alchemy key', 'Adds zkSync, Linea, Scroll, Blast and HyperEVM tokens.', st.alchemy, st.alchemy ? '\u2713 Saved' : 'Not set', 'password', 'Alchemy API key')}
      ${opt('coingecko', 'CoinGecko demo key', 'Avoids public rate limits on prices.', st.coingecko, st.coingecko ? '\u2713 Saved' : 'Not set', 'password', 'CoinGecko demo key')}
      ${opt('solana', 'Solana server', 'Uses the public server unless you add your own.', st.solanaRpc, st.solanaRpc ? '\u2713 Your own' : 'Public', 'text', 'https://…')}
      </div><p class="snote">Keys are stored only on this computer, encrypted by Windows for your user account.</p>`;
  } else if (setTab === 'updates') {
    const u = S.update || { state: 'off' }, nv = esc(u.version || '');
    const line = { off: 'Updates run in the installed app.', idle: 'Checks when the app starts and every 6 hours.', checking: 'Checking for updates\u2026', current: 'Up to date' + (u.at ? ' \u00b7 checked ' + esc(timeStr(u.at)) : ''), downloading: 'Downloading ' + nv + '\u2026', ready: 'Version ' + nv + ' is downloaded. It installs when the app restarts.', error: esc(u.msg || "Couldn't check for updates") }[u.state] || '';
    const btn = u.state === 'ready' ? '<button class="btn sm pri" data-act="update-install">Restart to update</button>' : u.state === 'off' || u.state === 'downloading' || u.state === 'checking' ? '' : '<button class="btn sm" data-act="update-check">Check for updates</button>';
    h = `<div class="group"><div class="srow updrow"><div class="logo"><i>$</i></div><div class="rt"><b>All My Money ${esc(S.version || '')}</b><span id="updline">${line}</span></div>${btn}</div></div><p class="snote">Updates download in the background and come only from this app's own signed releases on GitHub. Each one is checked against its signature before it installs.</p><p class="snote" id="updmsg"></p>`;
  } else {
    h = `<div class="glabel">How this stays current</div><div class="group">
      ${srow('Schwab', "Read through Schwab's own free API every 30 minutes. Schwab asks you to sign in again about once a week.", '')}
      ${srow('Banks and cards', "Read through Plaid's free plan every few hours. Some banks ask you to reconnect now and then.", '')}
      ${srow('Crypto', 'Read every 20 minutes from public data, using only your public addresses. Coin prices from CoinGecko; Hyperliquid, Pendle, Lighter and Polymarket value their own positions.', '')}
      ${srow('History', 'Saved once a day on this computer while the app or its tray icon is running.', '')}
      </div><p class="snote">Read only. Nothing in this app can move money.</p>`;
  }
  $('#setBody').innerHTML = h;
  if (keyEdit) $('#set-' + keyEdit)?.focus();
}

/* ---------- events ---------- */
document.addEventListener('click', async (e) => {
  const m = $('#menu');
  if (!m.hidden && !m.contains(e.target) && !e.target.closest('[data-menu], [data-hmenu]')) closeMenu();
  if (setTab && e.target.id === 'setdlg') return closeSettings();
  const b = e.target.closest('button');
  const xp = e.target.closest('[data-xp]');
  if (xp && (!b || b === xp)) return toggleXp(xp.dataset.xp);
  if (!b || b.disabled) return;
  const d = b.dataset;
  if (d.view) { closeSettings(); return show(d.view); }
  if (b.id === 'cogBtn') return setTab ? closeSettings() : openSettings('general');
  if (b.id === 'setClose') return closeSettings();
  if (d.st) { setTab = d.st; keyEdit = null; return renderSettings(); }
  if (d.theme) return api.setPref({ key: 'theme', value: d.theme });
  if (b.id === 'set-login') return api.setPref({ key: 'openAtLogin', value: b.getAttribute('aria-checked') !== 'true' });
  if (d.keyedit !== undefined) { keyEdit = d.keyedit || null; return renderSettings(); }
  if (b.id === 'addBtn') return openForm();
  if (b.id === 'fCancel' || b.id === 'fClose') return closeForm();
  if (b.id === 'syncAll') { b.disabled = true; b.querySelector('span').textContent = 'Syncing\u2026'; await api.syncAll(); b.disabled = false; b.querySelector('span').textContent = 'Sync'; return; }
  if (d.menu) { if (menuFor === b) return closeMenu(); closeMenu(); return openMenu(b); }
  if (d.hmenu) { if (menuFor === b) return closeMenu(); closeMenu(); return openMenu(b); }
  if (d.rw) { riskWin = d.rw; return render(); }
  if (d.r) { range = d.r; hoverT = null; document.querySelectorAll('#range button').forEach((x) => x.classList.toggle('on', x === b)); return render(); }
  if (d.f) { hfilter = d.f; return render(); }
  if (d.add) return openForm(null, d.add);
  if (d.type) { fs.type = d.type; fs.chain = ''; msg(''); drawForm(); if (d.type === 'wallet') $('#f-addr')?.focus(); return; }
  if (d.go) return go(d.go, b);
  if (d.help) return api.openHelp({ which: d.help });
  if (d.hide) { closeMenu(); return api.setPref({ key: 'hide', value: d.hide }); }
  if (d.show) return api.setPref({ key: 'show', value: d.show });
  if (d.include) return api.setPref({ key: 'include', value: d.include });
  if (d.exclude) return api.setPref({ key: 'exclude', value: d.exclude });
  if (d.sync) { closeMenu(); busyUi[d.sync] = true; render(); await api.syncSource({ id: d.sync }); delete busyUi[d.sync]; return render(); }
  if (d.edit) return openForm(sources().find((s) => s.id === d.edit));
  if (d.del) {
    if (confirmDel !== d.del) { confirmDel = d.del; b.textContent = 'Press again to remove'; setTimeout(() => { if (confirmDel === d.del) { confirmDel = null; if (document.contains(b)) b.textContent = 'Remove'; } }, 5000); return; }
    confirmDel = null; closeMenu(); return api.removeSource({ id: d.del });
  }
  if (d.excl) { closeMenu(); const s = sources().find((x) => x.id === d.src), a = s && s.accounts.find((x) => x.id === d.excl); return a && api.updateAccount({ sourceId: d.src, accountId: d.excl, excluded: !a.excluded }); }
  if (d.setkey) { const i = $('#set-' + d.setkey); const r = await api.setKeys({ kind: d.setkey, values: d.setkey === 'solana' ? { url: i.value } : { key: i.value } }); if (r && r.ok === false) { alertMsg(r.msg); return; } i.value = ''; keyEdit = null; settingsDrawn = ''; return renderSettings(); }
  if (d.clearkey) { await api.setKeys({ kind: d.clearkey, values: d.clearkey === 'solana' ? { url: '' } : { key: '' } }); settingsDrawn = ''; return renderSettings(); }
  if (d.act === 'schwab-signin') { closeMenu(); openForm(null, 'schwab'); return; }
  if (d.act === 'plaid-reconnect') { closeMenu(); b.disabled = true; const r = await api.plaidReconnect({ id: d.id }); b.disabled = false; if (r && r.ok === false && r.msg) alert(r.msg); return; }
  if (d.act === 'schwab-reset' || d.act === 'schwab-setup') { closeSettings(); if (d.act === 'schwab-reset') resetKeys.schwab = true; openForm(null, 'schwab'); return; }
  if (d.act === 'plaid-reset' || d.act === 'plaid-setup') { closeSettings(); if (d.act === 'plaid-reset') resetKeys.plaid = true; openForm(null, 'bank'); return; }
  if (d.act === 'about-updates') return openSettings('updates');
  if (d.act === 'folder') return api.openFolder();
  if (d.act === 'update-check') return api.checkUpdate().then((r) => { if (r && r.msg) alertMsg(r.msg); });
  if (d.act === 'update-install') return api.installUpdate();
});
// Expanders keep their state here, by id, so a refresh redraws them the way the user left them.
function toggleXp(id) { if (open.has(id)) open.delete(id); else open.add(id); render(); const el = document.querySelector(`[data-xp="${CSS.escape(id)}"]`); if (el) el.focus(); }
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.cat) api.updateAccount({ sourceId: t.dataset.src, accountId: t.dataset.cat, cat: t.value });
  if (t.id === 'f-cat' && fs) fs.cat = t.value;
});
document.addEventListener('input', (e) => {
  const t = e.target; if (!fs) return;
  if (t.id === 'f-addr') {
    fs.addr = t.value; const det = Calc.detect(t.value);
    $('#f-det').innerHTML = detHtml(det);
    if ((det.chain === 'zcash-shielded') !== !!$('#f-qty')) { const pos = t.selectionStart; drawForm(); const n = $('#f-addr'); n.focus(); n.setSelectionRange(pos, pos); }
  }
  if (t.id === 'f-name') fs.name = t.value;
  if (t.id === 'f-qty') fs.qty = t.value;
  if (t.id === 'f-val') fs.value = t.value;
});
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === ',') { e.preventDefault(); return setTab ? closeSettings() : openSettings('general'); }
  if (e.key === 'Escape') {
    if (!$('#menu').hidden) return closeMenu();
    if (!$('#dlg').hidden) return closeForm();
    if (setTab) return closeSettings();
    return;
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr[data-xp]')) { e.preventDefault(); return toggleXp(e.target.dataset.xp); }
  // Keep keyboard focus inside an open dialog or the Settings sheet.
  if (e.key === 'Tab') {
    const box = !$('#dlg').hidden ? $('#dlg .dialog') : setTab ? $('#setdlg .sheet') : null;
    if (!box) return;
    const f = [...box.querySelectorAll('button:not([disabled]), input:not([disabled]), select, [tabindex="0"]')].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); } else if (!box.contains(document.activeElement)) { e.preventDefault(); f[0].focus(); }
  }
});
$('#dlg').addEventListener('mousedown', (e) => { if (e.target.id === 'dlg') closeForm(); });
window.addEventListener('resize', closeMenu);
document.addEventListener('scroll', closeMenu, true);

api.onState((s) => { S = s; render(); });
api.getState().then((s) => { S = s; show(view); });
setInterval(render, 60e3);

// The version, always at the bottom of the side menu, with the update state. A downloaded update adds a pill with
// a Restart button. Clicking the version opens Settings > Updates.
function footer() {
  const el = $('#foot');
  if (!el || !S) return;
  const u = S.update || { state: 'off' }, nv = esc(u.version || '');
  const line = { downloading: ' \u00b7 Downloading ' + nv + '\u2026', error: " \u00b7 Couldn't check for updates" }[u.state] || '';
  const key = JSON.stringify([S.version, u.state, u.version]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = (u.state === 'ready' ? '<div class="updpill"><span>Update ready</span><button data-act="update-install" title="Restart to update to version ' + nv + '">Restart</button></div>' : '')
    + '<button class="ver" data-act="about-updates" title="About and updates">' + 'All My Money ' + esc(S.version || '') + line + '</button>';
}

function alertMsg(t) { const el = document.querySelector('#updmsg'); if (el) el.textContent = t; }
