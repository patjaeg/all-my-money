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

let S = null, range = '3M', fs = null, busyUi = {}, confirmDel = null;
const resetKeys = { schwab: false, plaid: false };
const hasKeys = (k) => (k === 'schwab' ? S.setup.schwabKeys : S.setup.plaidKeys) && !resetKeys[k];
const CHAIN_LABEL = { evm: 'Ethereum-style', solana: 'Solana', bitcoin: 'Bitcoin', zcash: 'Zcash', 'zcash-shielded': 'Zcash (shielded)' };
const KIND_LABEL = { schwab: 'Schwab', plaid: 'Through Plaid', wallet: 'Crypto wallet', manual: 'Typed in' };

const sources = () => (S && S.sources) || [];
const hidden = () => (S && S.prefs.hidden) || [];
// What decides which tokens count toward the total (see Calc.pricing).
const view = () => ({ hidden: hidden(), include: (S && S.prefs.include) || [], liq: (S && S.prices.liq) || null, px: (S && S.prices.px) || null });
const PX = () => (S && S.prices.px) || {};
const totals = () => Calc.totals(sources(), PX(), view());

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
  const crypto = Calc.cryptoHoldings(sources(), px, view()).filter((h) => !h.hidden && h.cg && !h.noqty && hist[h.cg] && hist[h.cg].length > 10);
  const bf = S.backfill || {};
  const bfAccounts = [];
  for (const s of sources()) for (const a of s.accounts || []) if (!a.excluded && bf[a.id] && bf[a.id].length) bfAccounts.push({ a, series: new Map(bf[a.id]) });
  if (!crypto.length && !bfAccounts.length) return [];
  const T = totals();
  const movingCrypto = crypto.reduce((t, h) => t + h.usd, 0);
  const movingBank = bfAccounts.reduce((t, x) => t + Calc.accountValue(x.a, px, view()), 0);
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

/* ---------- alerts ---------- */
function alerts() {
  const out = [];
  if (S.demo) out.push(['', 'Demo mode: these accounts are made up.', '']);
  for (const s of sources()) {
    const st = S.status[s.id] || {};
    if (s.kind === 'schwab') {
      if (st.needsLogin) out.push(['bad', 'Schwab needs you to sign in again. Your Schwab balances are from ' + ago(s.syncedAt) + '.', `<button class="pri" data-act="schwab-signin">Sign in to Schwab</button>`]);
      else if (s.signInDue && s.signInDue - Date.now() < 36 * 3600e3) out.push(['', 'Your Schwab sign-in ends ' + dateStr(s.signInDue) + '. Sign in again to keep syncing.', `<button data-act="schwab-signin">Sign in to Schwab</button>`]);
    } else if (s.kind === 'wallet') {
      if (st.partial) out.push(['bad', esc(s.name) + ': ' + esc(st.warn || 'part of this wallet') + '. Your total may be low until it reads in full, so history waits.', `<button data-sync="${esc(s.id)}">Try again</button>`]);
      else if (st.stale) out.push(['bad', esc(s.name) + ': ' + esc(st.stale.names.join(', ')) + ' not updated, showing the value from ' + esc(ago(st.stale.at)) + '.', `<button data-sync="${esc(s.id)}">Try again</button>`]);
      if (st.mismatch) out.push(['', esc(s.name) + ': ' + esc(st.mismatch) + ' from what the app lists. Check the Hyperliquid rows.', '']);
    } else if (s.kind === 'plaid' && st.needsLogin) out.push(['bad', esc(s.name) + ' needs you to reconnect through Plaid.', `<button class="pri" data-act="plaid-reconnect" data-id="${esc(s.id)}">Reconnect</button>`]);
  }
  $('#alerts').innerHTML = out.map(([c, t, b]) => `<div class="alert ${c}"><span>${t}</span>${b}</div>`).join('');
}

/* ---------- render ---------- */
function render() {
  if (!S) return;
  alerts();
  footer();
  const T = totals(), px = PX(), ch = S.prices.ch || {};
  $('#total').textContent = usd(T.total);
  $('#asof').textContent = S.prices.at ? 'Updated ' + new Date(S.prices.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : sources().length ? 'Waiting for live prices' : '';
  let d24 = 0, has24 = false;
  for (const h of Calc.cryptoHoldings(sources(), px, view())) { const r = h.cg ? ch[h.cg] : null; if (!h.hidden && r != null && !h.noqty && px[h.cg]) { d24 += h.qty * px[h.cg] * r / (100 + r); has24 = true; } }
  const A = actual(), E = estimate(), now = Date.now();
  const ref = (t) => A.length && A[0][0] <= t ? valueAt(A, t) : valueAt(E, t);
  const firstT = Math.min(A.length ? A[0][0] : Infinity, E.length ? E[0][0] : Infinity);
  const jan1 = new Date(new Date().getFullYear(), 0, 1).getTime();
  const m1 = firstT <= now - 30 * 864e5 ? ref(now - 30 * 864e5) : null;
  const yFull = firstT <= jan1 + 864e5, y0 = isFinite(firstT) ? ref(yFull ? jan1 : firstT) : null;
  const yLabel = yFull || !isFinite(firstT) ? 'This year' : 'Since ' + new Date(firstT).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const k30 = m1 == null ? null : T.total - m1, ky = y0 == null ? null : T.total - y0, cls = (v) => v == null ? '' : v >= 0 ? 'up' : 'dn';
  const assets = T.total + T.by.debt;
  $('#kpis').innerHTML = [
    ['Crypto today', has24 ? sgn(d24) : '–', has24 ? cls(d24) : ''],
    ['Past 30 days', k30 == null ? '–' : sgn(k30) + ' (' + pct(k30 / m1 * 100) + ')', cls(k30)],
    [yLabel, ky == null ? '–' : sgn(ky) + ' (' + pct(ky / y0 * 100) + ')', cls(ky)],
    ['Crypto share', assets ? Math.round(T.by.crypto / assets * 100) + '%' : '–', '']
  ].map(([l, v, c]) => `<div class="kpi"><b class="${c}">${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  $('#title').textContent = !sources().length ? 'Your money, in one place' : k30 != null && Math.abs(k30) >= 1 ? `Net worth ${k30 >= 0 ? 'up' : 'down'} ${short(Math.abs(k30))} in 30 days` : `${short(T.total)} across ${sources().length} ${sources().length === 1 ? 'source' : 'sources'}`;

  const maxK = Math.max(1, ...Calc.ORDER.map((k) => T.by[k]));
  const kinds = Calc.ORDER.filter((k) => k !== 'debt' || T.by.debt), kShare = Calc.shares(kinds.map((k) => (k === 'debt' ? 0 : T.by[k])));
  $('#kinds').innerHTML = kinds.map((k, i) => { const v = T.by[k], p = kShare[i]; return `<div class="row"><span>${Calc.CATS[k]}</span><div class="bar"><i style="width:${(v / maxK * 100).toFixed(1)}%;background:var(--k-${k})"></i></div><b>${esc(k === 'debt' ? '−' + usd(v) : usd(v))}${k === 'debt' || p == null ? '' : ` <span class="muted small">${p}%</span>`}</b></div>`; }).join('');

  renderSources(T);

  const secs = Calc.securityHoldings(sources());
  $('#secs').innerHTML = secs.slice(0, 15).map((h) => `<tr><td><b>${esc(h.sym)}</b><span class="sub">${esc(h.sym === 'Cash' ? h.accounts.join(', ') : h.name)}</span></td><td class="n">${esc(h.sym === 'Cash' ? '' : qtyf(h.qty))}</td><td class="n">${esc(usd(h.usd))}</td></tr>`).join('') || `<tr><td colspan="3" class="muted">Connect Schwab or another brokerage to see holdings here.</td></tr>`;
  $('#secnote').textContent = secs.length > 15 ? `Showing the largest 15 of ${secs.length}.` : '';

  const H = Calc.cryptoHoldings(sources(), px, view()), shown = H.filter((h) => !h.hidden), cv = shown.reduce((t, h) => t + h.usd, 0);
  const cShare = Calc.shares(shown.map((h) => h.usd));
  $('#coins').innerHTML = shown.map((h, i) => {
    const p = h.cg && px[h.cg], r = h.cg ? ch[h.cg] : null;
    const price = p ? usd(p, p < 10 ? 3 : 2) : h.qty ? usd(h.usd / h.qty, h.usd / h.qty < 10 ? 4 : 2) : '–';
    return `<tr><td><b>${esc(h.sym)}</b>${cv && cShare[i] != null ? ` <span class="muted small">${cShare[i]}%</span>` : ''}<span class="sub">${esc(h.name)}</span></td><td class="small muted">${esc(h.where.join(', '))}</td><td class="n">${esc(h.noqty ? '–' : qtyf(h.qty))}</td><td class="n">${esc(price)}</td><td class="n ${r == null ? '' : r >= 0 ? 'up' : 'dn'}">${esc(pct(r))}</td><td class="n">${esc(usd(h.usd))}</td><td><button class="lnk" data-hide="${esc(h.sym)}">Hide</button></td></tr>`;
  }).join('') || `<tr><td colspan="7" class="muted">Add a crypto wallet to see tokens here.</td></tr>`;
  $('#pxnote').textContent = S.prices.err || (S.prices.at ? 'Coins priced live by CoinGecko. Only widely traded coins count toward your total.' : '');
  // Tokens with no reliable price (airdrops, thinly traded coins) count as $0. Listed here with the reason, never
  // with a link or an action beyond counting it, since airdropped tokens are a common scam lure.
  const U = Calc.unpricedHoldings(sources(), px, view());
  $('#unpriced').innerHTML = U.length ? `<details><summary>${U.length} unpriced token${U.length === 1 ? '' : 's'}, counted as $0${U.some((u) => u.included) ? ' (some included by you)' : ''}</summary><table class="tbl small"><tbody>${U.map((u) => `<tr><td><b>${esc(u.sym)}</b><span class="sub">${esc(u.name || '')}</span></td><td class="muted">${esc(u.chain || '')}</td><td class="n">${esc(u.qty == null ? '–' : qtyf(u.qty))}</td><td class="muted">${esc(u.reason)}</td><td>${u.included ? `<span class="small">Counted at ${esc(usd(u.usd))}</span> <button class="lnk" data-exclude="${esc(u.key)}">Stop counting</button>` : `<button class="lnk" data-include="${esc(u.key)}">Count it anyway</button>`}</td></tr>`).join('')}</tbody></table><p class="muted small">Never trade, swap or "claim" a token you don't recognize. Airdropped tokens are a common way to steal crypto.</p></details>` : '';
  $('#hidden').innerHTML = hidden().length ? 'Hidden: ' + hidden().map((s) => `${esc(s)} <button class="lnk" data-show="${esc(s)}">Show</button>`).join(' ') : '';
  renderSettings();
  draw();
}

function statusText(s) {
  const st = S.status[s.id] || {};
  if (st.busy || busyUi[s.id]) return 'Syncing…';
  if (st.needsLogin) return `<span class="warn">${s.kind === 'schwab' ? 'Sign-in needed' : 'Reconnect needed'}</span>`;
  if (st.err) return `<span class="warn">${esc(st.err)}</span>${s.syncedAt ? `<span class="sub">Last good sync ${esc(ago(s.syncedAt))}</span>` : ''}`;
  if (s.kind === 'manual') { const t = s.accounts[0] && s.accounts[0].updatedAt; return `<span class="${t && Date.now() - t > 35 * 864e5 ? 'warn' : ''}">Typed in ${esc(ago(t))}</span>`; }
  let txt = 'Synced ' + esc(ago(s.syncedAt));
  if (st.warn) txt += `<span class="sub">${esc(st.warn)}</span>`;
  if (s.kind === 'schwab' && s.signInDue) txt += `<span class="sub">Sign-in good until ${esc(dateStr(s.signInDue))}</span>`;
  return txt;
}

function renderSources(T) {
  const L = sources(), px = PX();
  $('#srcs').innerHTML = L.map((s) => {
    const sub = s.kind === 'wallet' ? CHAIN_LABEL[s.chain] + ' · ' + shortAddr(s.addr) : s.kind === 'plaid' ? (s.plaidKind === 'invest' ? 'Brokerage' : 'Bank') + ' through Plaid' : KIND_LABEL[s.kind];
    const st = S.status[s.id] || {};
    let btns = '';
    if (s.kind !== 'manual') btns += `<button class="lnk" data-sync="${esc(s.id)}"${st.busy ? ' disabled' : ''}>Sync</button>`;
    if (s.kind === 'schwab') btns += `<button class="lnk" data-act="schwab-signin">Sign in</button>`;
    if (s.kind === 'plaid') btns += `<button class="lnk" data-act="plaid-reconnect" data-id="${esc(s.id)}">Reconnect</button>`;
    if (s.kind === 'manual' || s.kind === 'wallet') btns += `<button class="lnk" data-edit="${esc(s.id)}">${s.kind === 'manual' || s.chain === 'zcash-shielded' ? 'Update' : 'Rename'}</button>`;
    btns += `<button class="lnk" data-del="${esc(s.id)}">${confirmDel === s.id ? 'Confirm remove' : 'Remove'}</button>`;
    const one = s.kind === 'wallet' || s.kind === 'manual';
    const catSel = (a) => `<select data-cat="${esc(a.id)}" data-src="${esc(s.id)}" aria-label="Counts as">${Calc.ORDER.map((k) => `<option value="${k}"${a.cat === k ? ' selected' : ''}>${Calc.CATS[k]}</option>`).join('')}</select>`;
    let h = `<tr class="src"><td><b>${esc(s.name)}</b><span class="sub">${esc(sub)}</span></td><td>${one && s.accounts[0] ? (s.kind === 'manual' ? catSel(s.accounts[0]) : '<span class="small muted">Crypto</span>') : ''}</td><td class="n"><b>${esc(usd(T.src[s.id] || 0))}</b></td><td class="small">${statusText(s)}</td><td>${btns}</td></tr>`;
    if (!one) for (const a of s.accounts || []) {
      const v = Calc.accountValue(a, px, view());
      h += `<tr class="acc${a.excluded ? ' off' : ''}"><td>${esc(a.name)}${a.last ? ` <span class="muted">…${esc(a.last)}</span>` : ''}</td><td>${catSel(a)}</td><td class="n">${esc(a.cat === 'debt' ? '−' + usd(v) : usd(v))}</td><td></td><td><button class="lnk" data-excl="${esc(a.id)}" data-src="${esc(s.id)}">${a.excluded ? 'Count it' : 'Leave out'}</button></td></tr>`;
    }
    if (!one && !(s.accounts || []).length) h += `<tr class="acc"><td colspan="5" class="muted">No accounts read yet.</td></tr>`;
    return h;
  }).join('') || `<tr><td colspan="5" class="muted">No accounts yet. Press Add account to connect Schwab, a bank or a crypto wallet.</td></tr>`;
}

/* ---------- chart ---------- */
function draw() {
  const svg = $('#chart'), W = svg.clientWidth || 700, H = Math.round(Math.max(220, Math.min(340, W * 0.42)));
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.style.height = H + 'px';
  if (!S) return;
  const now = Date.now(), t0 = now - { '1M': 30, '3M': 91, '1Y': 365 }[range] * 864e5;
  const A = actual().filter((p) => p[0] >= t0), fa = A.length ? A[0][0] : now;
  const E = estimate().filter((p) => p[0] >= t0 && p[0] <= fa + 864e5), all = [...A, ...E];
  if (!all.length) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">${sources().length ? 'Your history starts with today' : 'Add an account to start your history'}</text>`; $('#chartnote').textContent = ''; return; }
  let lo = Math.min(...all.map((p) => p[1])), hi = Math.max(...all.map((p) => p[1]));
  const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad;
  const pl = 4, pr = 60, pt = 14, pb = 26, x = (t) => pl + (t - t0) / (now - t0) * (W - pl - pr), y = (v) => pt + (hi - v) / (hi - lo) * (H - pt - pb);
  const path = (s) => s.map((p, i) => (i ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1)).join('');
  let g = '';
  for (let i = 0; i <= 3; i++) { const v = lo + (hi - lo) * i / 3, yy = y(v); g += `<line x1="${pl}" x2="${W - pr}" y1="${yy}" y2="${yy}" stroke="var(--line)"/><text x="${W - pr + 6}" y="${yy + 4}">${esc(short(v))}</text>`; }
  for (const f of [0, 0.5, 1]) { const t = t0 + (now - t0) * f; g += `<text x="${x(t)}" y="${H - 6}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}">${esc(new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }))}</text>`; }
  if (E.length > 1) { g += `<path d="${path(E)}" fill="none" stroke="var(--mut)" stroke-width="2" stroke-dasharray="5 5"/>`; const p = E[Math.floor(E.length * 0.12)]; g += `<text class="lbl" x="${x(p[0]) + 4}" y="${Math.max(12, y(p[1]) - 10)}" style="fill:var(--mut)">Estimate</text>`; }
  if (A.length > 1) { g += `<path d="${path(A)}L${x(A.at(-1)[0])} ${H - pb}L${x(A[0][0])} ${H - pb}Z" fill="var(--y)" opacity=".35"/><path d="${path(A)}" fill="none" stroke="var(--ink)" stroke-width="2.5"/>`; }
  if (A.length) { const p = A.at(-1); g += `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="5" fill="var(--ink)" stroke="var(--y)" stroke-width="2"/>`; }
  svg.innerHTML = g;
  $('#chartnote').textContent = E.length > 1 ? 'Dashed: estimate from today\'s holdings at past prices and past bank balances. Solid: saved each day.' : A.length > 1 ? 'Saved each day while the app runs.' : '';
}
new ResizeObserver(() => draw()).observe($('#chart'));
document.querySelectorAll('.rng button').forEach((b) => b.addEventListener('click', () => { range = b.dataset.r; document.querySelectorAll('.rng button').forEach((x) => x.classList.toggle('on', x === b)); draw(); }));

/* ---------- add account ---------- */
const TYPES = {
  schwab: 'Schwab', bank: 'Bank or credit card', invest: 'Other brokerage or retirement', wallet: 'Crypto wallet', manual: 'Something else'
};
function openForm(edit) {
  fs = edit ? { edit: edit.id, type: edit.kind === 'manual' ? 'manual' : 'wallet', name: edit.name, addr: edit.addr || '', chain: edit.chain || '', qty: edit.qty ?? '', value: edit.accounts && edit.accounts[0] ? edit.accounts[0].value : '', cat: edit.accounts && edit.accounts[0] ? edit.accounts[0].cat : 'invest' } : { type: '', name: '', addr: '', chain: '', qty: '', value: '', cat: 'invest' };
  $('#form').hidden = false; $('#fMsg').textContent = ''; drawForm();
  (edit ? $('#f-name') : $('#fTypes button'))?.focus();
}
function closeForm() { fs = null; $('#form').hidden = true; }
const msg = (t, bad) => { $('#fMsg').innerHTML = t ? `<span class="${bad ? 'warn' : ''}">${esc(t)}</span>` : ''; };

function keyFields(kind) {
  if (kind === 'schwab') return `
    <ol class="steps">
      <li>Go to <button class="lnk" data-help="schwab">developer.schwab.com</button>, create a free developer account, then choose <b>Create App</b>.</li>
      <li>Pick the API product <b>Accounts and Trading Production</b>. Set the callback URL to <b>${esc(S.setup.schwabCallback)}</b> exactly. Any app name works.</li>
      <li>Wait until the app's status reads <b>Ready For Use</b>. Schwab says this takes a few days.</li>
      <li>Paste the app's key and secret here. Then sign in with your normal Schwab login and tick the accounts to share.</li>
    </ol>
    <div class="f"><label for="k-a">App Key</label><input id="k-a" autocomplete="off" spellcheck="false"></div>
    <div class="f"><label for="k-b">Secret</label><input id="k-b" type="password" autocomplete="off"></div>
    <div class="f"><label for="k-c">Callback URL (must match your Schwab app)</label><input id="k-c" value="${esc(S.setup.schwabCallback)}" spellcheck="false"></div>`;
  return `
    <ol class="steps">
      <li>Sign up free at <button class="lnk" data-help="plaid">dashboard.plaid.com</button>. Plaid's free Trial plan covers up to 10 bank logins. Plaid checks your identity and asks you to accept its terms.</li>
      <li>Open <button class="lnk" data-help="plaidKeys">Developers → Keys</button> and copy your <b>client_id</b> and your <b>Production</b> secret.</li>
      <li>Paste them here, then pick your bank on Plaid's page and sign in there.</li>
    </ol>
    <div class="f"><label for="k-a">client_id</label><input id="k-a" autocomplete="off" spellcheck="false"></div>
    <div class="f"><label for="k-b">Production secret</label><input id="k-b" type="password" autocomplete="off"></div>`;
}

function drawForm() {
  if (!fs) return;
  $('#fTitle').textContent = fs.edit ? 'Edit ' + fs.name : 'What are you adding?';
  $('#fTypes').innerHTML = fs.edit ? '' : Object.entries(TYPES).map(([k, t]) => `<button data-type="${k}" class="${fs.type === k ? 'on' : ''}" aria-pressed="${fs.type === k}">${esc(t)}</button>`).join('');
  const t = fs.type;
  let h = '', btns = '';
  if (t === 'schwab') {
    if (!hasKeys('schwab')) { h = keyFields('schwab'); btns = `<button class="pri" data-go="schwab-keys">Save and sign in</button>`; }
    else if (!fs.browser) { h = `<p>Sign in with your Schwab login on Schwab's own page, and tick the accounts to share. The app never sees your Schwab password.</p><p class="small muted">If Schwab's page won't load or loops in the app window, use your web browser instead.</p>`; btns = `<button class="pri" data-go="schwab-signin">Sign in to Schwab</button><button data-go="schwab-browser">Use my web browser instead</button>`; }
    else { h = `<ol class="steps"><li>Sign in on the Schwab page that opened in your browser and tick the accounts to share.</li><li>Schwab then sends the browser to <b>${esc((S.setup && S.setup.schwabCallback) || 'https://127.0.0.1:8182')}</b>, which shows an error page. That's expected.</li><li>Copy the whole address from the browser bar and paste it here within a few minutes.</li></ol><div class="f"><label for="f-paste">Address from the browser bar</label><input id="f-paste" spellcheck="false" autocomplete="off" placeholder="https://127.0.0.1:8182/?code=…"></div>`; btns = `<button class="pri" data-go="schwab-paste">Finish sign-in</button><button data-go="schwab-browser">Open Schwab again</button>`; }
  } else if (t === 'bank' || t === 'invest') {
    if (!hasKeys('plaid')) { h = keyFields('plaid'); btns = `<button class="pri" data-go="plaid-keys">Save and connect</button>`; }
    else { h = `<p>Pick your ${t === 'bank' ? 'bank or card' : 'brokerage'} on Plaid's page and sign in there. The app never sees your bank password.</p>`; btns = `<button class="pri" data-go="plaid-link">Connect</button>`; }
  } else if (t === 'wallet') {
    const det = Calc.detect(fs.addr), chain = fs.chain || det.chain;
    h += `<div class="f"><label for="f-addr">Public wallet address</label><input id="f-addr" spellcheck="false" autocomplete="off" placeholder="0x…, a Solana address, bc1… or t1…" value="${esc(fs.addr)}"${fs.edit ? ' disabled' : ''}><div class="det" id="f-det">${det.chain ? '<b>' + esc(CHAIN_LABEL[det.chain]) + '</b> ' : ''}${esc(det.msg)}</div></div>`;
    if (chain === 'zcash-shielded') h += `<div class="f"><label for="f-qty">ZEC in this wallet</label><input id="f-qty" inputmode="decimal" value="${esc(fs.qty)}"></div>`;
    h += `<div class="f"><label for="f-name">Name</label><input id="f-name" placeholder="${esc(chain ? CHAIN_LABEL[chain] + ' wallet' : 'Wallet')}" value="${esc(fs.name)}"></div>`;
    if (!fs.edit) h += `<p class="small muted">Only the public address is needed. Never paste a seed phrase or private key into any app.</p>`;
    btns = `<button class="pri" data-go="wallet">${fs.edit ? 'Save' : 'Add wallet'}</button>`;
  } else if (t === 'manual') {
    h += `<p class="small muted">For anything no service can read, like a shielded account or a house. You update the number yourself.</p>`;
    h += `<div class="f"><label for="f-name">Name</label><input id="f-name" value="${esc(fs.name)}"></div>`;
    if (!fs.edit) h += `<div class="f"><label for="f-cat">Counts as</label><select id="f-cat">${Calc.ORDER.map((k) => `<option value="${k}"${fs.cat === k ? ' selected' : ''}>${Calc.CATS[k]}</option>`).join('')}</select></div>`;
    h += `<div class="f"><label for="f-val">Balance today ($)</label><input id="f-val" inputmode="decimal" value="${esc(fs.value)}"></div>`;
    btns = `<button class="pri" data-go="manual">${fs.edit ? 'Save' : 'Add'}</button>`;
  }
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
    if (await run(el, () => api.setKeys({ kind: 'schwab', values: { appKey: v('#k-a'), appSecret: v('#k-b'), callback: v('#k-c') } }))) { resetKeys.schwab = false; S = await api.getState(); drawForm(); go('schwab-signin', $('#fBtns button')); }
  } else if (what === 'schwab-signin') {
    msg('Finish signing in on the Schwab window.');
    if (await run(el, () => api.schwabSignIn())) closeForm();
  } else if (what === 'schwab-browser') {
    if (await run(el, () => api.schwabBrowser())) { fs.browser = true; drawForm(); msg('Schwab opened in your browser.'); }
  } else if (what === 'schwab-paste') {
    if (await run(el, () => api.schwabPaste({ url: v('#f-paste') }))) closeForm();
  } else if (what === 'plaid-keys') {
    if (await run(el, () => api.setKeys({ kind: 'plaid', values: { clientId: v('#k-a'), secret: v('#k-b') } }))) { resetKeys.plaid = false; S = await api.getState(); drawForm(); go('plaid-link', $('#fBtns button')); }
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

/* ---------- settings ---------- */
let settingsDrawn = '';
function renderSettings() {
  const st = S.setup, key = JSON.stringify([st, S.prefs.openAtLogin, S.update, S.version]);
  if (key === settingsDrawn) return; // don't wipe what's being typed
  settingsDrawn = key;
  const card = (title, body) => `<div class="card"><h3>${title}</h3>${body}</div>`;
  const keyRow = (kind, label, has, help, type = 'password') => `<div class="inline"><input id="set-${kind}" type="${type}" placeholder="${has ? 'Saved. Paste a new one to replace it' : label}" autocomplete="off" spellcheck="false"><button data-setkey="${kind}">Save</button>${has ? `<button class="lnk" data-clearkey="${kind}">Remove</button>` : ''}</div>${help ? `<p><button class="lnk" data-help="${help}">Get one free</button></p>` : ''}`;
  $('#setgrid').innerHTML = [
    card('Start with Windows', `<p>Keeps syncing and saving daily history from the system tray.</p><label class="check"><input type="checkbox" id="set-login"${S.prefs.openAtLogin ? ' checked' : ''}> Open in the tray when I sign in to Windows</label>`),
    card('Schwab app', `<p>${st.schwabKeys ? 'Key and secret saved.' : 'Not set up yet. Use Add account → Schwab.'} Callback: ${esc(st.schwabCallback)}</p>${st.schwabKeys ? `<button data-act="schwab-reset">Replace key and secret</button>` : ''}`),
    card('Plaid', `<p>${st.plaidKeys ? 'Client ID and secret saved.' : 'Not set up yet. Use Add account → Bank or credit card.'}</p>${st.plaidKeys ? `<button data-act="plaid-reset">Replace client ID and secret</button>` : ''}`),
    card('More Ethereum networks (optional)', `<p>Without a key the app reads Ethereum, Base, Arbitrum, Optimism and Unichain from public explorers. A free Alchemy key adds Polygon, zkSync, Linea, Scroll, Blast, BNB Chain, Avalanche and tokens on HyperEVM.</p>${keyRow('alchemy', 'Alchemy API key', st.alchemy, 'alchemy')}`),
    card('Faster price updates (optional)', `<p>A free CoinGecko demo key avoids public rate limits.</p>${keyRow('coingecko', 'CoinGecko demo key', st.coingecko, 'coingecko')}`),
    card('Solana server (optional)', `<p>The public Solana server is used by default. Paste your own server address (for example from Helius) if reads fail.</p>${keyRow('solana', 'https://…', st.solanaRpc, '', 'text')}`),
    card('Your data', `<p>Accounts, history and encrypted keys live in your Windows user folder.</p><button data-act="folder">Open data folder</button>`),
    card('Updates', updateCard())
  ].join('');
}

/* ---------- events ---------- */
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (b.id === 'addBtn') return fs ? closeForm() : openForm();
  if (b.id === 'fCancel') { resetKeys.schwab = resetKeys.plaid = false; return closeForm(); }
  if (b.id === 'syncAll') { b.disabled = true; b.textContent = 'Syncing…'; await api.syncAll(); b.disabled = false; b.textContent = 'Sync now'; return; }
  if (d.type) { fs.type = d.type; fs.chain = ''; msg(''); drawForm(); return; }
  if (d.go) return go(d.go, b);
  if (d.help) return api.openHelp({ which: d.help });
  if (d.hide) return api.setPref({ key: 'hide', value: d.hide });
  if (d.show) return api.setPref({ key: 'show', value: d.show });
  if (d.include) return api.setPref({ key: 'include', value: d.include });
  if (d.exclude) return api.setPref({ key: 'exclude', value: d.exclude });
  if (d.sync) { busyUi[d.sync] = true; render(); await api.syncSource({ id: d.sync }); delete busyUi[d.sync]; return render(); }
  if (d.edit) return openForm(sources().find((s) => s.id === d.edit));
  if (d.del) {
    if (confirmDel !== d.del) { confirmDel = d.del; render(); setTimeout(() => { if (confirmDel === d.del) { confirmDel = null; render(); } }, 5000); return; }
    confirmDel = null; return api.removeSource({ id: d.del });
  }
  if (d.excl) { const s = sources().find((x) => x.id === d.src), a = s && s.accounts.find((x) => x.id === d.excl); return a && api.updateAccount({ sourceId: d.src, accountId: d.excl, excluded: !a.excluded }); }
  if (d.setkey) { const i = $('#set-' + d.setkey); const r = await api.setKeys({ kind: d.setkey, values: d.setkey === 'solana' ? { url: i.value } : { key: i.value } }); if (r && r.ok === false) alert(r.msg); else { i.value = ''; settingsDrawn = ''; } return; }
  if (d.clearkey) { await api.setKeys({ kind: d.clearkey, values: d.clearkey === 'solana' ? { url: '' } : { key: '' } }); settingsDrawn = ''; return; }
  if (d.act === 'schwab-signin') { openForm(); fs.type = 'schwab'; drawForm(); $('#form').scrollIntoView({ block: 'start' }); return; }
  if (d.act === 'plaid-reconnect') { b.disabled = true; const r = await api.plaidReconnect({ id: d.id }); b.disabled = false; if (r && r.ok === false && r.msg) alert(r.msg); return; }
  if (d.act === 'schwab-reset') { resetKeys.schwab = true; openForm(); fs.type = 'schwab'; drawForm(); $('#form').scrollIntoView({ behavior: 'smooth' }); return; }
  if (d.act === 'plaid-reset') { resetKeys.plaid = true; openForm(); fs.type = 'bank'; drawForm(); $('#form').scrollIntoView({ behavior: 'smooth' }); return; }
  if (d.act === 'folder') return api.openFolder();
  if (d.act === 'update-check') return api.checkUpdate().then((r) => { if (r && r.msg) alertMsg(r.msg); });
  if (d.act === 'update-install') return api.installUpdate();
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.cat) api.updateAccount({ sourceId: t.dataset.src, accountId: t.dataset.cat, cat: t.value });
  if (t.id === 'set-login') api.setPref({ key: 'openAtLogin', value: t.checked });
  if (t.id === 'f-cat' && fs) fs.cat = t.value;
});
document.addEventListener('input', (e) => {
  const t = e.target; if (!fs) return;
  if (t.id === 'f-addr') {
    fs.addr = t.value; const det = Calc.detect(t.value);
    $('#f-det').innerHTML = (det.chain ? '<b>' + esc(CHAIN_LABEL[det.chain]) + '</b> ' : '') + esc(det.msg);
    if ((det.chain === 'zcash-shielded') !== !!$('#f-qty')) { const pos = t.selectionStart; drawForm(); const n = $('#f-addr'); n.focus(); n.setSelectionRange(pos, pos); }
  }
  if (t.id === 'f-name') fs.name = t.value;
  if (t.id === 'f-qty') fs.qty = t.value;
  if (t.id === 'f-val') fs.value = t.value;
});

api.onState((s) => { S = s; render(); });
api.getState().then((s) => { S = s; render(); });
setInterval(render, 60e3);

// The version, always at the bottom of the window, with the update state and its one button when there is one.
function footer() {
  const el = $('#foot');
  if (!el || !S) return;
  const u = S.update || { state: 'off' }, nv = esc(u.version || '');
  const line = {
    checking: 'Checking for updates\u2026',
    current: 'Up to date',
    downloading: 'Downloading version ' + nv + '\u2026',
    ready: 'Version ' + nv + ' is ready',
    error: "Couldn't check for updates"
  }[u.state] || '';
  const btn = u.state === 'ready' ? ' <button class="pri" data-act="update-install">Restart to update</button>'
    : u.state === 'error' || u.state === 'current' || u.state === 'idle' ? ' <button class="lnk" data-act="update-check">Check for updates</button>' : '';
  const key = JSON.stringify([S.version, u.state, u.version]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = 'All My Money ' + esc(S.version || '') + (line ? ' \u00b7 ' + line : '') + btn;
}

function alertMsg(t) { const el = document.querySelector('#updmsg'); if (el) el.textContent = t; }
function updateCard() {
  const u = S.update || { state: 'off' }, v = esc(S.version || '');
  const line = {
    off: 'Automatic updates run in the installed app.',
    idle: 'Checks for updates when the app starts and every 6 hours.',
    checking: 'Checking for updates…',
    current: 'You have the latest version.',
    downloading: 'Downloading version ' + esc(u.version || '') + '…',
    ready: 'Version ' + esc(u.version || '') + ' is ready. It installs when the app restarts.',
    error: esc(u.msg || "Couldn't check for updates.")
  }[u.state] || '';
  const btn = u.state === 'ready' ? '<button class="pri" data-act="update-install">Restart to update</button>'
    : u.state === 'off' || u.state === 'downloading' || u.state === 'checking' ? '' : '<button data-act="update-check">Check now</button>';
  return `<p>Version ${v}. ${line}</p><p class="small muted">Updates come only from this app's GitHub Releases page, and each download is checked against its published fingerprint before it installs.</p>${btn}<p class="small" id="updmsg"></p>`;
}
