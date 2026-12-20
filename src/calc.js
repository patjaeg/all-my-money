// Shared by the main process (Node) and the window (browser). No dependencies.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Calc = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const CATS = { invest: 'Investments', retire: 'Retirement', cash: 'Cash', crypto: 'Crypto', debt: 'Cards and loans' };
  const ORDER = ['invest', 'retire', 'cash', 'crypto', 'debt'];

  // Ticker -> CoinGecko id, for coins whose live price we track.
  const CG = {
    ETH: 'ethereum', WETH: 'ethereum', STETH: 'staked-ether', WSTETH: 'wrapped-steth', BTC: 'bitcoin', WBTC: 'bitcoin',
    CBBTC: 'bitcoin', UBTC: 'bitcoin', SOL: 'solana', WSOL: 'solana', HYPE: 'hyperliquid', WHYPE: 'hyperliquid',
    ZEC: 'zcash', USDC: 'usd-coin', USDT: 'tether', USDT0: 'tether', DAI: 'dai', ARB: 'arbitrum', OP: 'optimism',
    LINK: 'chainlink', UNI: 'uniswap', AAVE: 'aave', JUP: 'jupiter-exchange-solana', BONK: 'bonk', ENA: 'ethena',
    USDE: 'ethena-usde', POL: 'polygon-ecosystem-token', MATIC: 'polygon-ecosystem-token', JITOSOL: 'jito-staked-sol',
    MSOL: 'msol', PURR: 'purr-2', UETH: 'ethereum', USOL: 'solana', UZEC: 'zcash', USDH: 'usd-coin'
  };
  const STABLE = { 'usd-coin': 1, tether: 1, dai: 1, 'ethena-usde': 1 };
  const cgFor = (sym) => CG[String(sym || '').toUpperCase()] || null;

  // Which tokens count toward the total. A token counts only when it has a reliable price: it is on the CG list
  // above (widely traded coins, checked by hand) and, once CoinGecko has answered, trades at least MIN_VOLUME a day
  // with a market value of at least MIN_MCAP. Everything else (airdropped and thinly traded tokens) counts as $0
  // unless the user chooses to include it. Rows that are dollar amounts a venue reports (a perps account, a vault)
  // carry usdRow and always count. Stocks and cash are not crypto and always count.
  const MIN_VOLUME = 1e6, MIN_MCAP = 1e7;
  // The third argument of the functions below is either the list of hidden tickers (older callers) or
  // { hidden, include, liq }: include holds the keys of tokens the user chose to count; liq maps a CoinGecko id
  // to { vol, mcap } as CoinGecko last reported them.
  const view = (v) => (Array.isArray(v) || v == null ? { hidden: v || [], include: [], liq: null, px: null } : { hidden: v.hidden || [], include: v.include || [], liq: v.liq || null, px: v.px || null });
  const holdKey = (h) => String(h.key || ('sym:' + String(h.sym || '').toUpperCase()));
  function pricing(h, v) {
    v = view(v);
    const included = v.include.includes(holdKey(h));
    // A dollar row its reader marked as not counted (a Pendle market that isn't active or is thinly traded).
    if (h.kind === 'crypto' && h.notCounted) return { counts: included, included, reason: String(h.notCounted) };
    if (h.kind !== 'crypto' || h.usdRow || h.qty == null) return { counts: true }; // qty null: a dollar amount, not a token
    // A wallet reader sets h.cg itself, only for a network's own coin or a contract on the list in tokens.js, so a
    // token that copies a known ticker gets null. Rows built without it (typed in, older data) fall back to the ticker.
    // Wallet rows saved by an older version (no pv) had cg set by ticker. Until the next good read replaces them,
    // trust that only for a network's own coin and Hyperliquid's own balances.
    const legacy = h.key && h.pv !== 2 && !/(:native|:staked)$|^(hl:|btc:|zec:|sol:So11111111111111111111111111111111111111112$)/.test(String(h.key));
    // Hyperliquid spot and Earn rows saved by 1.1.0 (pv 2) were priced by ticker: $0 until re-read, which pins
    // them by token index (pv 3).
    const hlOld = /^hl:(spot|earn):/.test(String(h.key || '')) && h.pv === 2;
    const cg = legacy || hlOld ? null : h.cg !== undefined ? h.cg : cgFor(h.sym);
    if (!cg) return { counts: included, included, reason: 'Not a widely traded coin, so there is no reliable price' };
    // The venue's own price must be close to the real coin's, or this is a look-alike.
    const real = v.px && v.px[cg], own = Number(h.price);
    if (real > 0 && own > 0 && (own / real < 0.8 || own / real > 1.25)) {
      return { counts: included, included, reason: "Its price here doesn't match the real coin, so it may be a copy" };
    }
    if (STABLE[cg]) return { counts: true };
    const l = v.liq && v.liq[cg];
    if (l && (!(Number(l.vol) >= MIN_VOLUME) || !(Number(l.mcap) >= MIN_MCAP))) {
      return { counts: included, included, reason: 'Thinly traded: about $' + Math.round(Number(l.vol) || 0).toLocaleString('en-US') + ' traded in the last day' };
    }
    return { counts: true };
  }
  const counts = (h, v) => pricing(h, v).counts;

  function holdingUsd(h, px, v) {
    if (v !== undefined && !counts(h, v)) return 0;
    if (h.cg && px && px[h.cg] != null && h.qty != null) return h.qty * px[h.cg];
    return Number(h.usd) || 0;
  }
  const isHidden = (h, v) => { const hidden = view(v).hidden; return h.kind === 'crypto' && hidden && hidden.includes(String(h.sym).toUpperCase()); };

  function accountValue(a, px, v) {
    if (a.fromHoldings) return (a.holdings || []).filter((h) => !isHidden(h, v)).reduce((t, h) => t + holdingUsd(h, px, v ?? []), 0);
    return Number(a.value) || 0;
  }

  // Tokens that count as $0, with the reason, for the collapsed list in the window.
  function unpricedHoldings(sources, px, v) {
    const out = [];
    for (const s of sources || []) for (const a of s.accounts || []) {
      if (a.excluded) continue;
      for (const h of a.holdings || []) {
        if (h.kind !== 'crypto') continue;
        const p = pricing(h, v);
        if (p.reason) out.push({ key: holdKey(h), sym: h.sym, name: h.name, qty: h.qty, chain: h.chain || s.name, reason: p.reason, included: !!p.included, usd: p.included ? holdingUsd(h, px) : 0 });
      }
    }
    return out;
  }

  // Net worth: assets minus card and loan balances.
  function totals(sources, px, hidden) {
    const by = { invest: 0, retire: 0, cash: 0, crypto: 0, debt: 0 };
    const src = {};
    for (const s of sources || []) {
      let sv = 0;
      for (const a of s.accounts || []) {
        if (a.excluded) continue;
        const v = accountValue(a, px, hidden);
        const cat = by[a.cat] != null ? a.cat : 'invest';
        by[cat] += v;
        sv += cat === 'debt' ? -v : v;
      }
      src[s.id] = sv;
    }
    const total = by.invest + by.retire + by.cash + by.crypto - by.debt;
    return { by, total, src };
  }

  // All crypto holdings across sources, merged by ticker.
  function cryptoHoldings(sources, px, hidden) {
    const m = {};
    for (const s of sources || []) for (const a of s.accounts || []) {
      if (a.excluded) continue;
      for (const h of a.holdings || []) {
        if (h.kind !== 'crypto') continue;
        const k = String(h.sym || '?').toUpperCase();
        if (!counts(h, hidden)) continue; // shown in the unpriced list instead
        const e = m[k] || (m[k] = { sym: k, name: h.name || k, qty: 0, usd: 0, cg: h.cg || null, noqty: false, hidden: isHidden(h, hidden), where: new Set() });
        if (h.qty != null) e.qty += Number(h.qty); else e.noqty = true;
        e.usd += holdingUsd(h, px, hidden ?? []);
        if (!e.cg && h.cg) e.cg = h.cg;
        e.where.add(h.chain || s.name);
      }
    }
    return Object.values(m).map((e) => ({ ...e, where: [...e.where] })).sort((a, b) => b.usd - a.usd);
  }

  function securityHoldings(sources) {
    const m = {};
    for (const s of sources || []) for (const a of s.accounts || []) {
      if (a.excluded) continue;
      for (const h of a.holdings || []) {
        if (h.kind !== 'security') continue;
        const k = String(h.sym || h.name || '?');
        const e = m[k] || (m[k] = { sym: k, name: h.name || k, qty: 0, usd: 0, accounts: new Set() });
        e.qty += Number(h.qty) || 0;
        e.usd += Number(h.usd) || 0;
        e.accounts.add(a.name);
      }
    }
    return Object.values(m).map((e) => ({ ...e, accounts: [...e.accounts] })).sort((a, b) => b.usd - a.usd);
  }

  const day = (d) => { d = d instanceof Date ? d : new Date(d); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const pday = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };

  // Whole-number percentages of the positive values that add up to exactly 100 (largest remainder).
  // Zero or negative values (debt, a perps loss, borrowed tokens) get null: they have no share of what's owned.
  function shares(values) {
    const v = values.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
    const total = v.reduce((a, b) => a + b, 0);
    if (!total) return values.map(() => null);
    const raw = v.map((x) => (x / total) * 100), out = raw.map(Math.floor);
    let left = 100 - out.reduce((a, b) => a + b, 0);
    const order = raw.map((x, i) => [x - Math.floor(x), i]).filter(([, i]) => v[i] > 0).sort((a, b) => b[0] - a[0]);
    for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left--) out[order[k][1]]++;
    return out.map((x, i) => (v[i] > 0 ? x : null));
  }

  // Works out the chain from the address format.
  function detect(raw) {
    const a = String(raw || '').trim();
    if (!a) return { chain: null, msg: '' };
    if (/^0x[0-9a-fA-F]{40}$/.test(a)) return { chain: 'evm', msg: 'Ethereum-style address. Covers Ethereum, layer-2 networks like Base and Arbitrum, Hyperliquid, Pendle, Lighter and Polymarket.' };
    if (/^bc1[02-9ac-hj-np-z]{11,71}$/i.test(a) || /^[13][1-9A-HJ-NP-Za-km-z]{25,33}$/.test(a)) return { chain: 'bitcoin', msg: 'Bitcoin address. The app reads its balance.' };
    if (/^t[13][1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return { chain: 'zcash', msg: 'Zcash transparent address. The app reads its balance.' };
    if (/^(zs1|u1)[0-9a-z]{20,}$/i.test(a)) return { chain: 'zcash-shielded', msg: 'Shielded Zcash address. Its balance is private by design, so type the ZEC amount below.' };
    if (/^[LMD][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a) && a.length <= 35) return { chain: null, msg: "That looks like a Litecoin or Dogecoin address. The app doesn't read those yet." };
    if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return { chain: null, msg: "That looks like a Tron address. The app doesn't read Tron yet." };
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return { chain: 'solana', msg: 'Solana address. Covers SOL, Solana tokens and staked SOL.' };
    if (/^0x/i.test(a)) return { chain: null, msg: "That looks like an Ethereum-style address, but it isn't 42 characters. Check for a missing character." };
    return { chain: null, msg: "This doesn't look like an Ethereum, Solana, Bitcoin or Zcash address." };
  }

  return { CATS, ORDER, CG, STABLE, MIN_VOLUME, MIN_MCAP, cgFor, pricing, counts, holdKey, unpricedHoldings, holdingUsd, accountValue, totals, cryptoHoldings, securityHoldings, day, pday, detect, shares };
});
