// Reads wallet balances from free public sources. No key is needed, except the optional free Alchemy key
// that widens coverage of Ethereum layer-2 networks.
const { req, reason } = require('../net');
const { cgFor, detect } = require('../calc');
const { EVM, DECIMALS, SYMBOL, evmId, solId, nativeId, hlId } = require('../tokens');

const ALCHEMY_NETWORKS = [
  ['eth-mainnet', 'Ethereum'], ['base-mainnet', 'Base'], ['arb-mainnet', 'Arbitrum'], ['opt-mainnet', 'Optimism'],
  ['matic-mainnet', 'Polygon'], ['zksync-mainnet', 'zkSync'], ['linea-mainnet', 'Linea'], ['scroll-mainnet', 'Scroll'],
  ['blast-mainnet', 'Blast'], ['unichain-mainnet', 'Unichain'], ['bnb-mainnet', 'BNB Chain'], ['avax-mainnet', 'Avalanche'],
  ['hyperliquid-mainnet', 'HyperEVM']
];
// Used without a key. Each is a public Blockscout explorer.
const BLOCKSCOUT = [
  ['https://eth.blockscout.com', 'Ethereum', 'ETH'],
  ['https://base.blockscout.com', 'Base', 'ETH'],
  ['https://arbitrum.blockscout.com', 'Arbitrum', 'ETH'],
  ['https://explorer.optimism.io', 'Optimism', 'ETH'],
  ['https://unichain.blockscout.com', 'Unichain', 'ETH']
];

// Used without a key when a network's explorer can't be read (or has none): each network's free public RPC
// node. It reads only the network's own coin and the token contracts listed in tokens.js, which are the only
// tokens that count toward the total anyway.
const RPC = [
  ['https://ethereum-rpc.publicnode.com', 'Ethereum', 'ETH'],
  ['https://arbitrum-one-rpc.publicnode.com', 'Arbitrum', 'ETH'],
  ['https://base-rpc.publicnode.com', 'Base', 'ETH'],
  ['https://optimism-rpc.publicnode.com', 'Optimism', 'ETH'],
  ['https://polygon-bor-rpc.publicnode.com', 'Polygon', 'POL'],
  ['https://avalanche-c-chain-rpc.publicnode.com', 'Avalanche', 'AVAX'],
  ['https://bsc-rpc.publicnode.com', 'BNB Chain', 'BNB']
];
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const fromUnits = (raw, dec) => {
  try {
    const big = typeof raw === 'string' && raw.startsWith('0x') ? BigInt(raw) : BigInt(String(raw).split('.')[0] || '0');
    const d = BigInt(10) ** BigInt(Number(dec) || 0);
    const whole = big / d, frac = big % d;
    return Number(whole) + Number(frac) / Number(d);
  } catch { return 0; }
};

// Token rows that look like spam: priced far above what trades in a day.
function looksFake(usd, volume24h) {
  return usd > 1000 && volume24h != null && Number.isFinite(volume24h) && usd > 2 * volume24h;
}

// Airdropped scam tokens often put a web address or a "claim your reward" line in their name. Never show it.
const LURE = /https?:|www\.|t\.me|\.(com|io|xyz|net|org|app|finance|gift|site|top|vip|live|link|info|cc|me)\b|claim|reward|airdrop|visit|voucher|redeem/i;
const clean = (t, fallback) => (t && LURE.test(String(t)) ? fallback : t);

function row(sym, name, qty, price, chain, extra = {}) {
  sym = clean(sym, 'HIDDEN');
  name = clean(name, 'Token name hidden (looks like an ad)');
  const usd = price != null ? qty * price : (extra.usd != null ? extra.usd : null);
  // pv 2: cg was set by contract or mint, not by ticker (see calc.pricing for rows saved before that).
  return { kind: 'crypto', sym: String(sym || '?'), name: name || sym, qty, price: price ?? null, usd: usd ?? 0, chain, cg: cgFor(sym), pv: 2, ...extra };
}

/* ---------- Ethereum-style ---------- */
async function evmAlchemy(addr, key) {
  const out = [], warn = [], failed = [];
  for (let i = 0; i < ALCHEMY_NETWORKS.length; i += 5) {
    const nets = ALCHEMY_NETWORKS.slice(i, i + 5);
    let pageKey;
    for (let page = 0; page < 10; page++) {
      const body = { addresses: [{ address: addr, networks: nets.map((n) => n[0]) }], withMetadata: true, withPrices: true, includeNativeTokens: true, includeErc20Tokens: true };
      if (pageKey) body.pageKey = pageKey;
      const r = await req(`https://api.g.alchemy.com/data/v1/${encodeURIComponent(key)}/assets/tokens/by-address`, { method: 'POST', json: body });
      for (const pe of (r && r.error && r.error.partialErrors) || []) {
        const net = ALCHEMY_NETWORKS.find((n) => n[0] === pe.network);
        warn.push(net ? net[1] : 'a network');
        // Unknown this time: keep that network's last values. Without a network name, every network in this batch.
        for (const n of net ? [net] : nets) if (!failed.includes(n[0] + ':')) failed.push(n[0] + ':');
      }
      for (const t of (r && r.data && r.data.tokens) || []) {
        const md = t.tokenMetadata || {};
        const chain = (ALCHEMY_NETWORKS.find((n) => n[0] === t.network) || [t.network, t.network])[1];
        const native = !t.tokenAddress;
        const sym = native ? (t.network === 'matic-mainnet' ? 'POL' : t.network === 'bnb-mainnet' ? 'BNB' : t.network === 'avax-mainnet' ? 'AVAX' : t.network === 'hyperliquid-mainnet' ? 'HYPE' : 'ETH') : md.symbol;
        const dec = native ? 18 : md.decimals;
        if (dec == null || !sym) continue;
        const qty = fromUnits(t.tokenBalance || '0x0', dec);
        if (!qty) continue;
        const p = (t.tokenPrices || []).find((x) => String(x.currency).toLowerCase() === 'usd');
        const price = p ? num(p.value) : null;
        const cg = native ? nativeId(sym) : evmId(chain, t.tokenAddress);
        if (price == null && !cg) continue; // no price and not a known contract: almost always spam
        out.push(row(sym, md.name || sym, qty, price, chain, { key: t.network + ':' + (t.tokenAddress || 'native'), cg }));
      }
      pageKey = r && r.data && r.data.pageKey;
      if (!pageKey) break;
    }
  }
  return { holdings: out, warn, failed };
}

async function evmBlockscout(addr) {
  const out = [], warn = [], failed = [], why = {};
  await Promise.all(BLOCKSCOUT.map(async ([base, chain, nativeSym]) => {
    try {
      const [info, toks] = await Promise.all([
        req(`${base}/api/v2/addresses/${addr}`).catch((e) => { if (e.status === 404) return null; throw e; }),
        req(`${base}/api/v2/addresses/${addr}/token-balances`).catch((e) => { if (e.status === 404) return []; throw e; })
      ]);
      if (info && info.coin_balance) {
        const qty = fromUnits(info.coin_balance, 18);
        if (qty) out.push(row(nativeSym, nativeSym === 'ETH' ? 'Ether' : nativeSym, qty, info.exchange_rate != null ? num(info.exchange_rate) : null, chain, { key: chain + ':native', cg: nativeId(nativeSym) }));
      }
      for (const t of Array.isArray(toks) ? toks : []) {
        const tk = t.token || {};
        if (tk.type !== 'ERC-20' || tk.exchange_rate == null) continue;
        if (tk.reputation && tk.reputation !== 'ok') continue;
        const qty = fromUnits(t.value, tk.decimals);
        if (!qty) continue;
        const price = num(tk.exchange_rate), usd = qty * price;
        if (looksFake(usd, tk.volume_24h != null ? num(tk.volume_24h) : null)) continue;
        const contract = tk.address_hash || tk.address;
        out.push(row(tk.symbol, tk.name, qty, price, chain, { key: chain + ':' + contract, cg: evmId(chain, contract) }));
      }
    } catch (e) { warn.push(chain); failed.push(chain + ':'); why[chain] = reason(e); } // keep this network's last values
  }));
  return { holdings: out, warn, failed, why };
}

// Reads one network's own coin and listed tokens from its public RPC node. Throws if the node can't be read.
const hexUnits = (hex, dec) => {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]*$/.test(hex)) throw new Error('bad RPC answer');
  const v = hex === '0x' ? 0n : BigInt(hex);
  const d = 10n ** BigInt(dec);
  return Number(v / d) + Number(v % d) / Number(d);
};
async function evmRpcChain(addr, url, chain, nativeSym) {
  const a = String(addr).toLowerCase();
  const tokens = Object.keys(DECIMALS[chain] || {});
  const calls = [{ jsonrpc: '2.0', id: 0, method: 'eth_getBalance', params: [a, 'latest'] },
    ...tokens.map((t, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'eth_call', params: [{ to: t, data: '0x70a08231' + a.slice(2).padStart(64, '0') }, 'latest'] }))];
  const r = await req(url, { method: 'POST', json: calls });
  if (!Array.isArray(r)) throw new Error('bad RPC answer');
  const byId = {};
  for (const x of r) if (x && typeof x.id === 'number') byId[x.id] = x;
  const res = (id) => { const x = byId[id]; if (!x || x.error || x.result == null) throw new Error('RPC call failed'); return x.result; };
  const out = [];
  const qty = hexUnits(res(0), 18);
  if (qty) out.push(row(nativeSym, nativeSym === 'ETH' ? 'Ether' : nativeSym, qty, null, chain, { key: chain + ':native', cg: nativeId(nativeSym) }));
  tokens.forEach((t, i) => {
    const q = hexUnits(res(i + 1), DECIMALS[chain][t]);
    const cg = EVM[chain][t];
    if (q) out.push(row(SYMBOL[cg] || cg, SYMBOL[cg] || cg, q, null, chain, { key: chain + ':' + t, cg }));
  });
  return out;
}

// Without a key: each network's explorer first (it also lists tokens that don't count), then its RPC node for a
// network whose explorer failed or that has no explorer here.
async function evmNoKey(addr) {
  const b = await evmBlockscout(addr);
  const out = [...b.holdings], warn = [], failed = [], why = {};
  const explored = new Set(BLOCKSCOUT.map((x) => x[1]));
  await Promise.all(RPC.map(async ([url, chain, nativeSym]) => {
    if (explored.has(chain) && !b.failed.includes(chain + ':')) return;
    try { out.push(...(await evmRpcChain(addr, url, chain, nativeSym))); } catch (e) { warn.push(chain); failed.push(chain + ':'); why[chain] = (b.why[chain] ? 'explorer ' + b.why[chain] + ', node ' : '') + reason(e); }
  }));
  // A network with an explorer but no RPC node here keeps the explorer's result.
  for (const f of b.failed) if (!RPC.some((x) => x[1] + ':' === f)) { failed.push(f); warn.push(f.slice(0, -1)); why[f.slice(0, -1)] = b.why[f.slice(0, -1)]; }
  return { holdings: out, warn, failed, why };
}

async function hyperEvmNative(addr) {
  const r = await req('https://rpc.hyperliquid.xyz/evm', { method: 'POST', json: { jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [addr, 'latest'] } });
  const qty = fromUnits(r && r.result ? r.result : '0x0', 18);
  return qty ? [row('HYPE', 'HYPE on HyperEVM', qty, null, 'HyperEVM', { key: 'hyperevm:native', cg: 'hyperliquid' })] : [];
}

/* ---------- Hyperliquid ---------- */
const hl = (body) => req('https://api.hyperliquid.xyz/info', { method: 'POST', json: body });

// Spot prices in USD from every spot pair, not only pairs quoted in USDC: a token quoted in USDT0, USDH or HYPE
// gets its price through that quote token.
function hlSpotPrices(meta) {
  const px = { USDC: 1 };
  if (!Array.isArray(meta) || !meta[0]) return px;
  const tokens = meta[0].tokens || [], universe = meta[0].universe || [], ctxs = meta[1] || [];
  const byIndex = {};
  for (const t of tokens) byIndex[t.index] = t.name;
  // Each market's context names its market in "coin" ("PURR/USDC", "@107"). Match on that when it's there, so a
  // context can never lend its price to another market; otherwise fall back to the same position.
  const ctxByCoin = {};
  for (const c of ctxs) if (c && typeof c.coin === 'string') ctxByCoin[c.coin] = c;
  const hasCoin = Object.keys(ctxByCoin).length > 0;
  const ctxFor = (u, i) => (hasCoin ? ctxByCoin[u.name] : ctxs[i]) || {};
  const pairs = universe.map((u, i) => { const c = ctxFor(u, i); return { base: byIndex[u.tokens && u.tokens[0]], quote: byIndex[u.tokens && u.tokens[1]], p: num(c.midPx || c.markPx), vol: num(c.dayNtlVlm) }; })
    .filter((x) => x.base && x.quote && x.p > 0)
    .sort((a, b) => (a.quote === 'USDC' ? -1 : 0) - (b.quote === 'USDC' ? -1 : 0) || b.vol - a.vol);
  for (let pass = 0; pass < 3; pass++) for (const x of pairs) if (px[x.base] == null && px[x.quote] != null) px[x.base] = x.p * px[x.quote];
  return px;
}

// Reads everything Hyperliquid holds for an address. Returns the rows, plus out.warn (what couldn't be read,
// in words) and out.failed (row keys or key prefixes ending in ':' whose values are unknown this time, so the
// app keeps their last good values instead of counting them as zero).
async function hyperliquid(addr) {
  const user = String(addr).toLowerCase(); // Hyperliquid keys accounts by the lower-case address
  const warn = [], failed = [];
  const miss = (what, key) => { if (!warn.includes(what)) warn.push(what); if (!failed.includes(key)) failed.push(key); };
  const NONE = Symbol('failed');
  const get = (body) => hl(body).catch(() => NONE);
  const [mode, spot, perps, meta, stake, vaults, earn, portfolio, dexes] = await Promise.all([
    get({ type: 'userAbstraction', user }),
    hl({ type: 'spotClearinghouseState', user }), // must work, or the whole Hyperliquid read fails
    get({ type: 'clearinghouseState', user }),
    hl({ type: 'spotMetaAndAssetCtxs' }),
    get({ type: 'delegatorSummary', user }),
    get({ type: 'userVaultEquities', user }),
    get({ type: 'borrowLendUserState', user }),
    get({ type: 'portfolio', user }),
    get({ type: 'perpDexs' })
  ]);
  const px = hlSpotPrices(meta);
  const tokenName = {};
  const tokenIdOf = {};
  if (Array.isArray(meta) && meta[0]) for (const t of meta[0].tokens || []) { tokenName[t.index] = t.name; tokenIdOf[t.index] = t.tokenId; }
  // A Hyperliquid token is priced as a real coin only when its index and name are pinned in tokens.js (hlId);
  // pv 3 marks rows priced that way (see calc.pricing for older rows).
  const coinRow = (sym, name, qty, chain, key, index) => row(sym, name, qty, px[sym] ?? null, chain, { key, cg: hlId(index, sym, tokenIdOf[index]), pv: 3 });
  // Only tokens with a reliable price count, here and in the app's total (see Calc.pricing); MAX-style airdrops don't.
  const sum = (rows) => rows.reduce((t, h) => t + (h.usdRow || h.cg ? h.usd || 0 : 0), 0);
  const official = portfolio === NONE ? null : hlPortfolioValue(portfolio);
  const near = (a, b) => Math.abs(a - b) <= Math.max(5, 0.02 * Math.abs(b));

  // Spot (and, for unified and portfolio-margin accounts, all collateral). Borrowed amounts come back negative.
  const spotRows = [];
  for (const b of (spot && spot.balances) || []) {
    const qty = num(b.total);
    if (qty) spotRows.push(coinRow(b.coin, b.coin, qty, 'Hyperliquid', 'hl:spot:' + b.coin, b.token));
  }

  // Perps: the main exchange plus builder-deployed (HIP-3) exchanges. A standard account's perps value is
  // separate money; a unified or portfolio-margin account keeps its collateral in spot, so only open profit counts.
  if (dexes === NONE) miss('Hyperliquid perps', 'hl:perps');
  const extraDexes = (Array.isArray(dexes) ? dexes : []).filter((d) => d && d.name).map((d) => d.name);
  const dexStates = await Promise.all(extraDexes.map((dex) => get({ type: 'clearinghouseState', user, dex })));
  if (perps === NONE || dexStates.includes(NONE)) miss('Hyperliquid perps', 'hl:perps');
  const states = [perps, ...dexStates].filter((r) => r && r !== NONE);
  const asStandard = states.reduce((t, r) => t + num(r.marginSummary && r.marginSummary.accountValue), 0);
  const asUnified = states.reduce((t, r) => t + (r.assetPositions || []).reduce((u, p) => u + num(p.position && p.position.unrealizedPnl), 0), 0);
  let unified = null;
  if (mode !== NONE && mode != null) unified = mode === 'unifiedAccount' || mode === 'portfolioMargin' || (typeof mode === 'object' && /unified|portfolio/i.test(JSON.stringify(mode)));
  else if (mode == null) unified = false; // no answer means the default account type

  // Vaults (including HLP).
  if (vaults === NONE) miss('Hyperliquid vaults', 'hl:vaults');
  const vEq = (Array.isArray(vaults) ? vaults : []).reduce((t, v) => t + num(v.equity), 0);
  const vaultRows = vEq ? [{ kind: 'crypto', sym: 'HL-VAULTS', name: 'Hyperliquid vaults (incl. HLP)', qty: null, price: null, usd: vEq, chain: 'Hyperliquid', cg: null, key: 'hl:vaults', usdRow: true }] : [];

  // Hyperliquid Earn (lending). Lent tokens may or may not already be inside the spot balance.
  if (earn === NONE) miss('Hyperliquid Earn', 'hl:earn:');
  const earnRows = [];
  for (const [tok, st] of (earn && earn !== NONE && earn.tokenToState) || []) {
    const sym = tokenName[tok] || 'Token ' + tok;
    const supplied = num(st && st.supply && st.supply.value);
    if (supplied) earnRows.push(row(sym, sym + ' in Hyperliquid Earn', supplied, px[sym] ?? null, 'Hyperliquid Earn', { key: 'hl:earn:' + sym, cg: hlId(Number(tok), sym, tokenIdOf[tok]), pv: 3 }));
  }

  // Staked HYPE is held apart from the trading account.
  if (stake === NONE) miss('Hyperliquid staking', 'hl:staked');
  const stakeRows = [];
  if (stake && stake !== NONE) {
    const staked = num(stake.delegated) + num(stake.undelegated) + num(stake.totalPendingWithdrawal);
    if (staked) stakeRows.push(row('HYPE', 'Staked HYPE', staked, px.HYPE ?? null, 'Hyperliquid staking', { key: 'hl:staked', cg: 'hyperliquid', pv: 3 }));
  }

  // Pick the reading that fits Hyperliquid's own account total, if it gave one. Its total covers spot, perps and
  // vaults; whether it covers staking or lending isn't documented, so each choice is tried with and without them.
  const perpChoices = unified == null ? [false, true] : [unified];
  const earnChoices = earnRows.length ? [false, true] : [false];
  let best = null;
  for (const u of perpChoices) for (const e of earnChoices) for (const st of [false, true]) {
    const v = sum(spotRows) + (u ? asUnified : asStandard) + vEq + (e ? sum(earnRows) : 0) + (st ? sum(stakeRows) : 0);
    const d = official == null ? 0 : Math.abs(v - official);
    // On a tie, prefer the reading Hyperliquid named, then the one without lending counted twice.
    if (!best || d < best.d - 1e-9) best = { u, e, d, v };
  }
  if (unified == null) {
    if (official == null && asStandard !== asUnified) miss('Hyperliquid account type', 'hl:perps');
    else if (official != null) unified = best.u;
    else unified = false;
  }
  const useEarn = official == null ? earnRows.length > 0 && !spotRows.length : best.e;

  const out = [...spotRows];
  if (!failed.includes('hl:perps')) {
    const perpUsd = unified ? asUnified : asStandard;
    if (perpUsd) out.push({ kind: 'crypto', sym: 'HL-PERPS', name: unified ? 'Hyperliquid perps, open profit or loss' : 'Hyperliquid perps account', qty: null, price: null, usd: perpUsd, chain: 'Hyperliquid', cg: null, key: 'hl:perps', usdRow: true });
  }
  out.push(...vaultRows);
  if (useEarn) out.push(...earnRows);
  out.push(...stakeRows);

  // Never add money from the cross-check. If nothing fits Hyperliquid's total, say so instead.
  if (official != null && !failed.length && best.d > Math.max(5, 0.02 * Math.abs(official))) {
    out.mismatch = { official, listed: best.v };
    warn.push('Hyperliquid\u2019s own total differs by $' + Math.round(Math.abs(official - best.v)).toLocaleString('en-US'));
  }
  out.warn = warn;
  out.failed = failed;
  return out;
}

// Latest value of Hyperliquid's own account-value history (spot plus perps), or null.
function hlPortfolioValue(p) {
  if (!Array.isArray(p)) return null;
  const pick = (name) => { const e = p.find((x) => Array.isArray(x) && x[0] === name); const h = e && e[1] && e[1].accountValueHistory; return Array.isArray(h) && h.length ? num(h[h.length - 1][1]) : null; };
  const v = pick('day') ?? pick('week') ?? pick('allTime');
  return v != null && isFinite(v) ? v : null;
}

/* ---------- Solana ---------- */
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];

async function solana(addr, rpc) {
  const url = rpc || 'https://api.mainnet-beta.solana.com';
  let id = 0;
  const call = async (method, params) => {
    const r = await req(url, { method: 'POST', json: { jsonrpc: '2.0', id: ++id, method, params } });
    if (r && r.error) throw new Error('Solana: ' + (r.error.message || 'request failed'));
    return r.result;
  };
  const bal = await call('getBalance', [addr]);
  const amounts = {}; // mint -> qty
  amounts[SOL_MINT] = num(bal && bal.value) / 1e9;
  for (const prog of TOKEN_PROGRAMS) {
    const r = await call('getTokenAccountsByOwner', [addr, { programId: prog }, { encoding: 'jsonParsed' }]);
    for (const a of (r && r.value) || []) {
      const info = a.account && a.account.data && a.account.data.parsed && a.account.data.parsed.info;
      if (!info) continue;
      const q = num(info.tokenAmount && info.tokenAmount.uiAmountString != null ? info.tokenAmount.uiAmountString : info.tokenAmount && info.tokenAmount.uiAmount);
      if (q) amounts[info.mint] = (amounts[info.mint] || 0) + q;
    }
  }
  // Native staked SOL, where this wallet is the withdraw authority. Some public servers refuse this, so it's optional.
  let staked = 0, stakeErr = false;
  try {
    const r = await call('getProgramAccounts', ['Stake11111111111111111111111111111111111111', { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, filters: [{ memcmp: { offset: 44, bytes: addr } }] }]);
    for (const a of r || []) staked += num(a.account && a.account.lamports) / 1e9;
  } catch { stakeErr = true; }

  const mints = Object.keys(amounts).filter((m) => amounts[m]);
  const meta = {};
  let priceErr = false;
  for (let i = 0; i < mints.length; i += 90) {
    const list = await req('https://lite-api.jup.ag/tokens/v2/search?query=' + mints.slice(i, i + 90).map(encodeURIComponent).join(',')).catch(() => { priceErr = true; return []; });
    for (const t of Array.isArray(list) ? list : []) meta[t.id] = t;
  }
  const out = [], failed = [];
  for (const m of mints) {
    const t = meta[m] || {};
    if (priceErr && m !== SOL_MINT && !meta[m]) { failed.push('sol:' + m); continue; } // unknown this time: keep the last value
    const sym = m === SOL_MINT ? 'SOL' : t.symbol;
    const price = t.usdPrice != null ? num(t.usdPrice) : null;
    const cg = m === SOL_MINT ? 'solana' : solId(m); // by mint, never by ticker
    if (!sym || (price == null && !cg)) continue;
    const usd = price != null ? amounts[m] * price : 0;
    if (m !== SOL_MINT && t.liquidity != null && usd > 1000 && num(t.liquidity) < usd) continue; // can't be real
    out.push(row(sym, m === SOL_MINT ? 'Solana' : t.name, amounts[m], price, 'Solana', { key: 'sol:' + m, cg }));
  }
  if (staked) {
    const p = meta[SOL_MINT] && meta[SOL_MINT].usdPrice != null ? num(meta[SOL_MINT].usdPrice) : null;
    out.push(row('SOL', 'Staked SOL', staked, p, 'Solana staking', { key: 'sol:staked', cg: 'solana' }));
  }
  const warn = [];
  if (stakeErr) { warn.push('staked SOL'); failed.push('sol:staked'); }
  if (priceErr) warn.push('Solana token prices');
  return { holdings: out, warn, failed, incomplete: failed.length > 0 };
}

/* ---------- Bitcoin and Zcash ---------- */
async function bitcoin(addr) {
  let r;
  try { r = await req(`https://mempool.space/api/address/${encodeURIComponent(addr)}`); }
  catch { r = await req(`https://blockstream.info/api/address/${encodeURIComponent(addr)}`); }
  const c = r.chain_stats || {}, m = r.mempool_stats || {};
  const sats = num(c.funded_txo_sum) - num(c.spent_txo_sum) + num(m.funded_txo_sum) - num(m.spent_txo_sum);
  return [row('BTC', 'Bitcoin', sats / 1e8, null, 'Bitcoin', { key: 'btc:' + addr })];
}

async function zcash(addr) {
  const r = await req(`https://api.blockchair.com/zcash/dashboards/address/${encodeURIComponent(addr)}`);
  const d = r && r.data && (r.data[addr] || Object.values(r.data)[0]);
  const zats = d && d.address ? num(d.address.balance) : 0;
  return [row('ZEC', 'Zcash', zats / 1e8, null, 'Zcash', { key: 'zec:' + addr })];
}

/* ---------- Pendle ---------- */
// Pendle's own positions API: every PT, YT and LP position the address holds, on every network Pendle runs on,
// each with its value in US dollars as Pendle reports it. Shown as dollar rows (like a Hyperliquid vault), so the
// PT token that may also show in the wallet list stays at $0 there and nothing is counted twice.
// Anyone can create a Pendle market and send its tokens to anyone, so a position counts only when Pendle lists
// its market as active with at least PENDLE_MIN_LIQUIDITY of liquidity; otherwise it is $0 with a reason (Pat
// can still count it by hand). If either answer isn't what Pendle normally sends, the read fails and the last
// values are kept.
// A PT that has matured drops off the active list, but it is still worth its redemption value until it is
// redeemed. So a PT keeps counting after its expiry if, and only if, the same position counted before (its market
// was active with enough liquidity when last read): a matured PT someone sends later never counted, so it stays $0.
const PENDLE_CHAINS = { 1: 'Ethereum', 10: 'Optimism', 56: 'BNB Chain', 146: 'Sonic', 5000: 'Mantle', 8453: 'Base', 42161: 'Arbitrum', 80094: 'Berachain', 999: 'HyperEVM' };
const PENDLE_MIN_LIQUIDITY = 1e6;
const PENDLE = 'https://api-v2.pendle.finance/core/v1';
const pendleExpiry = (e) => { const d = new Date(e); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
async function pendle(addr, prev = []) {
  const a = String(addr).toLowerCase();
  const r = await req(`${PENDLE}/dashboard/positions/database/${a}?filterUsd=0.1`);
  if (!r || !Array.isArray(r.positions)) throw new Error('Pendle sent something other than a positions list');
  const found = [];
  for (const c of r.positions) {
    if (!c || typeof c !== 'object') throw new Error('Pendle sent something other than a positions list');
    if (c.errorMessage) throw new Error('Pendle could not read every network');
    const chainId = Number(c.chainId);
    for (const p of Array.isArray(c.openPositions) ? c.openPositions : []) {
      const market = String((p && p.marketId) || '').split('-').pop().toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(market)) continue;
      for (const [kind, label] of [['pt', 'PT'], ['yt', 'YT'], ['lp', 'LP']]) {
        const usd = num(p[kind] && p[kind].valuation);
        if (usd > 0) found.push({ chainId, market, kind, label, usd });
      }
    }
  }
  if (!found.length) return [];
  // Market details for every market held: name, expiry, liquidity. Only active markets come back.
  const ids = [...new Set(found.map((f) => f.chainId + '-' + f.market))];
  const marketList = async (active, list) => {
    const out = {};
    for (let i = 0; i < list.length; i += 20) {
      const m = await req(`${PENDLE}/markets/all?isActive=${active}&ids=${encodeURIComponent(list.slice(i, i + 20).join(','))}`);
      const L = Array.isArray(m) ? m : m && Array.isArray(m.markets) ? m.markets : m && Array.isArray(m.results) ? m.results : null;
      if (!L) throw new Error('Pendle sent something other than a market list');
      for (const x of L) {
        const id = String((x && (x.id || (x.chainId + '-' + x.address))) || '').toLowerCase();
        if (id) out[id] = x;
      }
    }
    return out;
  };
  const info = await marketList(true, ids);
  // A PT that counted last time and whose market is no longer active: look up its expiry among inactive markets.
  const counted = new Set((prev || []).filter((h) => h && /^pendle:/.test(String(h.key)) && !h.notCounted).map((h) => String(h.key)));
  const keyOf = (f) => 'pendle:' + f.chainId + ':' + f.market + ':' + f.kind;
  const recheck = [...new Set(found.filter((f) => f.kind === 'pt' && !info[f.chainId + '-' + f.market] && (counted.has(keyOf(f)) || (prev || []).some((h) => h && h.key === keyOf(f) && h.matured))).map((f) => f.chainId + '-' + f.market))];
  const old = recheck.length ? await marketList(false, recheck) : {};
  return found.map((f) => {
    const id = f.chainId + '-' + f.market;
    const m = info[id];
    const chain = PENDLE_CHAINS[f.chainId] || 'network ' + f.chainId;
    const liq = m ? num((m.details && m.details.liquidity) ?? (m.liquidity && m.liquidity.usd)) : 0;
    const title = m && m.name ? clean(String(m.name).slice(0, 40), 'a market') + (m.expiry && pendleExpiry(m.expiry) ? ', expires ' + pendleExpiry(m.expiry) : '') : 'market ' + f.market.slice(0, 6) + '\u2026' + f.market.slice(-4);
    const o = old[id], exp = o && Date.parse(o.expiry);
    const key = keyOf(f), wasMatured = (prev || []).some((h) => h && h.key === key && h.matured && !h.notCounted);
    // Matured and counted before: counts at Pendle's value until redeemed.
    if (!m && o && f.kind === 'pt' && Number.isFinite(exp) && exp <= Date.now() && (counted.has(key) || wasMatured)) {
      const t = clean(String(o.name || '').slice(0, 40), 'a market') || 'a market';
      return { kind: 'crypto', sym: 'PENDLE-PT', name: 'Pendle PT ' + t + ', matured ' + pendleExpiry(o.expiry) + ', ready to redeem (' + chain + ')', qty: null, price: null, usd: f.usd,
        chain: 'Pendle', cg: null, key, usdRow: true, pv: 2, matured: true };
    }
    const notCounted = !m ? 'Pendle doesn\u2019t list this market as active' : liq < PENDLE_MIN_LIQUIDITY ? 'Thinly traded: about $' + Math.round(liq).toLocaleString('en-US') + ' of liquidity in its Pendle market' : '';
    return { kind: 'crypto', sym: 'PENDLE-' + f.label, name: 'Pendle ' + f.label + ' ' + title + ' (' + chain + ')', qty: null, price: null, usd: f.usd,
      chain: 'Pendle', cg: null, key, usdRow: true, pv: 2, ...(notCounted ? { notCounted } : {}) };
  });
}

/* ---------- Lighter ---------- */
// Lighter's public account API, read by the wallet's address: each trading account's value (Lighter's own
// total_asset_value, which is collateral plus open profit or loss) and each pool share the account holds, valued at
// the pool's value per share. A pool that the address runs itself is skipped, since its value is other people's
// money; the address's own shares in it still count. If an answer isn't what Lighter normally sends, the read
// fails and the last values are kept.
const LIGHTER = 'https://mainnet.zklighter.elliot.ai/api/v1/account';
const LIGHTER_MAX_POOLS = 10;
const dec = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
async function lighterAccounts(by, value) {
  let r;
  try { r = await req(`${LIGHTER}?by=${by}&value=${encodeURIComponent(value)}`); } catch (e) {
    // Lighter answers 400 or 404 with "not found" for an address that has never used it.
    if ((e.status === 400 || e.status === 404) && /not\s*found/i.test(String(e.message))) return [];
    throw e;
  }
  if (!r || typeof r !== 'object' || !Array.isArray(r.accounts)) throw new Error('Lighter sent something other than an account list');
  return r.accounts;
}
async function lighter(addr) {
  const accounts = await lighterAccounts('l1_address', addr);
  const out = [], pools = new Map();
  for (const a of accounts) {
    if (!a || typeof a !== 'object') throw new Error('Lighter sent something other than an account list');
    const idx = Number(a.account_index ?? a.index);
    if (!Number.isSafeInteger(idx) || idx < 0) throw new Error('Lighter sent an account with no number');
    for (const s of Array.isArray(a.shares) ? a.shares : []) {
      const p = Number(s && s.public_pool_index), n = Number(s && s.shares_amount);
      if (!Number.isSafeInteger(p) || p < 0 || !(n >= 0)) throw new Error('Lighter sent a pool share it couldn\u2019t read');
      if (n > 0) pools.set(p, (pools.get(p) || 0) + n);
    }
    const isPool = a.pool_info && Number(a.pool_info.total_shares) > 0;
    if (isPool) continue;
    const v = dec(a.total_asset_value ?? a.collateral);
    if (v === null) continue;
    if (Number.isNaN(v)) throw new Error('Lighter sent an account value it couldn\u2019t read');
    if (Math.abs(v) < 0.01) continue;
    out.push({ kind: 'crypto', sym: 'LIGHTER', name: 'Lighter trading account' + (accounts.length > 1 ? ' ' + idx : ''), qty: null, price: null, usd: v,
      chain: 'Lighter', cg: null, key: 'lighter:acct:' + idx, usdRow: true, pv: 2 });
  }
  if (pools.size > LIGHTER_MAX_POOLS) throw new Error('Lighter listed more pools than the app reads');
  for (const [p, n] of pools) {
    const [pool] = await lighterAccounts('index', String(p));
    const total = Number(pool && pool.pool_info && pool.pool_info.total_shares), tav = dec(pool && pool.total_asset_value);
    if (!pool || Number(pool.account_index ?? pool.index) !== p || !(total > 0) || tav == null || Number.isNaN(tav)) throw new Error('Lighter sent a pool it couldn\u2019t read');
    const nm = clean(String(pool.name || '').slice(0, 40), '') || 'pool ' + p;
    out.push({ kind: 'crypto', sym: 'LIGHTER-POOL', name: 'Lighter ' + nm + ' (' + (n / total * 100 < 0.01 ? '<0.01' : (n / total * 100).toFixed(2)) + '% of the pool)', qty: null, price: null,
      usd: Math.max(0, n / total * tav), chain: 'Lighter', cg: null, key: 'lighter:pool:' + p, usdRow: true, pv: 2 });
  }
  return out;
}

/* ---------- Polymarket ---------- */
// Polymarket keeps a person's positions and cash in a proxy wallet on Polygon, not in the address they sign with.
// Its public profile lookup gives that proxy for the address. A proxy never changes, so once found it is kept with
// the wallet (known) and the lookup isn't needed again: a broken lookup can't make the positions read as none. If
// the address has no profile, the address itself is asked and nothing is kept. Then its public data API lists the open positions and the resolved ones not yet cashed in, each with
// Polymarket's own value in US dollars. A row counts only if its price is between 0 and 1 and the value matches
// shares times price, so an answer that doesn't add up fails the read and the last values are kept.
const POLY_PROFILE = 'https://gamma-api.polymarket.com/public-profile';
const POLY_POSITIONS = 'https://data-api.polymarket.com/v2/positions';
async function polymarketProxy(addr, known) {
  if (/^0x[0-9a-f]{40}$/.test(String(known || ''))) return { proxy: known, found: true };
  let p;
  try { p = await req(`${POLY_PROFILE}?address=${addr.toLowerCase()}`); } catch (e) {
    if (e.status === 404) return { proxy: addr.toLowerCase(), found: false };
    throw e;
  }
  const w = String((p && (p.proxyWallet || p.proxy_wallet)) || '').toLowerCase();
  if (!w) return { proxy: addr.toLowerCase(), found: false };
  if (!/^0x[0-9a-f]{40}$/.test(w)) throw new Error('Polymarket sent a wallet address it couldn\u2019t read');
  return { proxy: w, found: true };
}
async function polymarket(addr, known) {
  const { proxy: user, found } = await polymarketProxy(addr, known);
  const out = [];
  // Cash waiting in the proxy wallet (USDC and USDC.e on Polygon), read from the public Polygon node. Only when the
  // proxy is a different address, since the wallet's own Polygon balance is read with the rest of the wallet.
  if (found && user !== String(addr).toLowerCase()) {
    const pol = RPC.find((x) => x[1] === 'Polygon');
    for (const h of await evmRpcChain(user, pol[0], 'Polygon', 'POL')) {
      if (h.cg !== 'usd-coin') continue;
      out.push({ ...h, name: 'Polymarket cash (' + h.sym + ')', chain: 'Polymarket', key: 'poly:cash:' + String(h.key).split(':').pop() });
    }
  }
  // The two lists can overlap (on Dec 22, 2026 both answered with the same positions), so each position is
  // counted once, by its outcome token. Whether it is ready to cash in comes from its own redeemable field.
  const seen = new Set();
  for (const status of ['OPEN', 'REDEEMABLE']) {
    let cursor = '';
    for (let page = 0; ; page++) {
      if (page >= 5) throw new Error('Polymarket listed more positions than the app reads');
      const r = await req(`${POLY_POSITIONS}?user=${user}&status=${status}&limit=500${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
      const list = Array.isArray(r) ? r : r && Array.isArray(r.data) ? r.data : r && r.data === null ? [] : null;
      if (!list) throw new Error('Polymarket sent something other than a positions list');
      for (const x of list) {
        if (!x || typeof x !== 'object') throw new Error('Polymarket sent something other than a positions list');
        const size = dec(x.current_size ?? x.size), price = dec(x.current_price ?? x.curPrice), value = dec(x.current_value ?? x.currentValue);
        if ([size, price, value].some((v) => v == null || Number.isNaN(v))) throw new Error('Polymarket sent a position it couldn\u2019t read');
        if (price < 0 || price > 1 || size < 0 || value < 0 || Math.abs(value - size * price) > Math.max(0.05, value * 0.02)) throw new Error('Polymarket sent a position whose value doesn\u2019t add up');
        if (value < 0.01) continue;
        const id = String(x.token_id ?? x.asset ?? x.asset_id ?? ((x.condition_id ?? x.conditionId ?? '') + ':' + (x.outcome_index ?? x.outcomeIndex ?? x.outcome ?? '')));
        if (!/^[0-9A-Za-z:x]{1,100}$/.test(id)) throw new Error('Polymarket sent a position it couldn\u2019t read');
        if (seen.has(id)) continue;
        seen.add(id);
        const ready = typeof x.redeemable === 'boolean' ? x.redeemable : status === 'REDEEMABLE';
        const title = clean(String(x.title || '').slice(0, 60), 'a market') || 'a market', outcome = clean(String(x.outcome || '').slice(0, 20), '');
        // Shares anyone can send: a position with no shares ever bought and no cost was sent by someone else. It
        // counts $0 until counted by hand (only when Polymarket reports both figures). The v2 spec names them
        // entry_cost_usdc and total_size; the older positions list calls them initialValue (or grossInitialValue)
        // and totalBought, so either spelling is read.
        const pick = (...v) => { for (const y of v) { const n = dec(y); if (n !== null) return n; } return null; };
        const cost = pick(x.entry_cost_usdc, x.initialValue, x.grossInitialValue), bought = pick(x.total_size, x.totalBought);
        const gifted = cost === 0 && bought === 0;
        out.push({ kind: 'crypto', sym: 'POLYMARKET', name: 'Polymarket: ' + title + (outcome ? ' (' + outcome + ')' : '') + (ready ? ', resolved, ready to cash in' : ''),
          qty: null, price: null, usd: value, chain: 'Polymarket', cg: null, key: 'poly:' + id, usdRow: true, pv: 2, ...(gifted ? { notCounted: 'Sent to this wallet, never bought, so it isn\u2019t counted' } : {}) });
      }
      cursor = r && r.pagination && r.pagination.next_cursor;
      if (!cursor || !list.length) break;
    }
  }
  if (found) out.proxy = user;
  return out;
}

// Reads one wallet. Returns { holdings, warn }.
async function readWallet(src, opts = {}) {
  const addr = String(src.addr || '').trim();
  // The saved network must match the address format, so a tampered data file can't send an address somewhere else.
  const det = detect(addr).chain;
  if (src.chain !== 'zcash-shielded' && det !== src.chain) throw new Error("This address doesn't match its network. Remove it and add it again.");
  switch (src.chain) {
    case 'evm': {
      const warn = [];
      const tasks = [
        (opts.alchemyKey ? evmAlchemy(addr, opts.alchemyKey) : evmNoKey(addr)).catch((e) => {
          if (opts.alchemyKey && e.status === 401) throw new Error('Alchemy rejected the key. Check it in Settings.');
          const all = opts.alchemyKey ? ALCHEMY_NETWORKS.map((n) => n[0] + ':') : [...new Set([...BLOCKSCOUT.map((b) => b[1]), ...RPC.map((b) => b[1])])].map((c) => c + ':');
          return { holdings: [], warn: ['Ethereum networks'], failed: all };
        }),
        hyperliquid(addr).then((h) => ({ holdings: [...h], warn: h.warn || [], failed: h.failed || [] })).catch((e) => ({ holdings: [], warn: ['Hyperliquid'], failed: ['hl:'], why: { Hyperliquid: reason(e) } })),
        pendle(addr, ((src.accounts || [])[0] || {}).holdings || []).then((h) => ({ holdings: h, warn: [] })).catch((e) => ({ holdings: [], warn: ['Pendle'], failed: ['pendle:'], why: { Pendle: reason(e) } })),
        lighter(addr).then((h) => ({ holdings: h, warn: [] })).catch((e) => ({ holdings: [], warn: ['Lighter'], failed: ['lighter:'], why: { Lighter: reason(e) } })),
        polymarket(addr, src.polyProxy).then((h) => ({ holdings: [...h], warn: [], polyProxy: h.proxy })).catch((e) => ({ holdings: [], warn: ['Polymarket'], failed: ['poly:'], why: { Polymarket: reason(e) } })),
        opts.alchemyKey ? Promise.resolve({ holdings: [], warn: [] }) : hyperEvmNative(addr).then((h) => ({ holdings: h, warn: [] })).catch((e) => ({ holdings: [], warn: ['HyperEVM'], failed: ['hyperevm:'], why: { HyperEVM: reason(e) } }))
      ];
      const parts = await Promise.all(tasks);
      const holdings = [], failed = [], why = {};
      let polyProxy;
      for (const p of parts) { holdings.push(...p.holdings); warn.push(...p.warn); failed.push(...(p.failed || [])); Object.assign(why, p.why || {}); if (p.polyProxy) polyProxy = p.polyProxy; }
      // Only when every part failed is it an error; a part that failed keeps its last values (failed).
      if (holdings.length === 0 && parts.every((p) => (p.failed || []).length > 0)) throw new Error("Couldn't reach the wallet sources: " + warn.join(', '));
      return { holdings, warn, failed, why, incomplete: failed.length > 0, ...(polyProxy ? { polyProxy } : {}) };
    }
    case 'solana': return solana(addr, opts.solanaRpc);
    case 'bitcoin': return { holdings: await bitcoin(addr), warn: [] };
    case 'zcash': return { holdings: await zcash(addr), warn: [] };
    case 'zcash-shielded': return { holdings: [row('ZEC', 'Zcash (shielded)', num(src.qty), null, 'Zcash', { key: 'zec:shielded' })], warn: [] };
    default: throw new Error('Unknown network');
  }
}

module.exports = { clean, readWallet, pendle, lighter, polymarket, hyperliquid, hlSpotPrices, hlPortfolioValue, solana, evmBlockscout, evmNoKey, evmRpcChain, evmAlchemy, bitcoin, zcash, fromUnits, looksFake };
