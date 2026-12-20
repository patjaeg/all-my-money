// Made-up accounts, used only when the app is started with AMM_DEMO=1 for testing. Nothing here is real.
const Calc = require('./calc');

function data() {
  const now = Date.now();
  const snaps = {};
  let v = 318000, seed = 11;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  for (let i = 60; i >= 1; i--) { v = v * (1 + r() * 0.014) + 220; snaps[Calc.day(new Date(now - i * 864e5))] = { t: now - i * 864e5, total: Math.round(v), by: {} }; }
  const backfill = {};
  const bf = [];
  let b = 9800;
  for (let i = 200; i >= 0; i--) { b += (i % 14 === 0 ? 3100 : -95) ; bf.push([Calc.day(new Date(now - i * 864e5)), Math.round(b)]); }
  backfill['plaid:chk'] = bf;
  return {
    version: 1,
    prefs: { hidden: [], openAtLogin: true },
    // Made-up risk numbers, so the Risk view can be checked before Schwab's Market Data is connected.
    // Each window's portfolio beta is the share-weighted sum of its class betas (0.63 x stocks + 0.2 x crypto).
    risk: { at: now, windows: Object.fromEntries([['90d', 1.03, 2.65, 0.34], ['1y', 1.01, 2.4, 0.37], ['3y', 0.99, 2.08, 0.31]].map(([w, bs, bc, cs]) => [w, {
      points: w === '90d' ? 62 : w === '1y' ? 52 : 156, beta: Math.round((0.63 * bs + 0.2 * bc) * 100) / 100,
      classes: [{ key: 'stocks', label: 'Stocks and funds', share: 0.63, beta: bs, corr: 0.98 }, { key: 'crypto', label: 'Crypto', share: 0.2, beta: bc, corr: cs }, { key: 'cash', label: 'Cash', share: 0.17, beta: 0, corr: 0 }, { key: 'bonds', label: 'Bonds', share: 0, beta: null }],
      corr: { labels: ['S&P 500', 'Stocks and funds', 'Crypto', 'Cash'], m: [[1, 0.97, cs + 0.01, 0.02], [0.97, 1, cs, 0.01], [cs + 0.01, cs, 1, -0.03], [0.02, 0.01, -0.03, 1]] } }])) },
    settings: {},
    backfill,
    hist: {},
    snaps,
    sources: [
      { id: 'schwab', kind: 'schwab', name: 'Schwab', syncedAt: now - 9 * 60e3, signInDue: now + 5 * 864e5, accounts: [
        { id: 'schwab:1', name: 'Individual brokerage', last: '498', cat: 'invest', value: 191340.22, holdings: [
          { kind: 'security', sym: 'VTI', name: 'Vanguard Total Stock Market ETF', qty: 410, usd: 132512.1 },
          { kind: 'security', sym: 'VXUS', name: 'Vanguard Total International Stock ETF', qty: 620, usd: 44330 },
          { kind: 'security', sym: 'Cash', name: 'Cash and money market', qty: null, usd: 14498.12 }] },
        { id: 'schwab:2', name: 'Test IRA', last: '042', cat: 'retire', value: 31337.25, holdings: [
          { kind: 'security', sym: 'SCHB', name: 'Schwab US Broad Market ETF', qty: 1250, usd: 31337.25 }] }] },
      { id: 'pbank', kind: 'plaid', plaidKind: 'bank', name: 'Sample Bank', syncedAt: now - 2 * 3600e3, accounts: [
        { id: 'plaid:chk', name: 'Checking', last: '4411', cat: 'cash', value: 14210.33, holdings: [] },
        { id: 'plaid:sav', name: 'High-yield savings', last: '9020', cat: 'cash', value: 22000, holdings: [] },
        { id: 'plaid:cc', name: 'Credit card', last: '1007', cat: 'debt', value: 1840.17, holdings: [] }] },
      { id: 'wevm', kind: 'wallet', chain: 'evm', addr: '0x0000000000000000000000000000000000000001', name: 'Main wallet', syncedAt: now - 4 * 60e3, accounts: [
        { id: 'wevm:w', name: 'Main wallet', cat: 'crypto', fromHoldings: true, holdings: [
          { kind: 'crypto', sym: 'HYPE', name: 'HYPE', qty: 640, price: 31, usd: 0, chain: 'Hyperliquid', cg: 'hyperliquid' },
          { kind: 'crypto', sym: 'HYPE', name: 'Staked HYPE', qty: 300, price: 31, usd: 0, chain: 'Hyperliquid staking', cg: 'hyperliquid' },
          { kind: 'crypto', sym: 'ETH', name: 'Ether', qty: 3.2, usd: 0, chain: 'Base', cg: 'ethereum' },
          { kind: 'crypto', sym: 'USDC', name: 'USD Coin', qty: 5100, usd: 0, chain: 'Arbitrum', cg: 'usd-coin' },
          { kind: 'crypto', sym: 'HL-PERPS', name: 'Hyperliquid perps account', qty: null, usd: 2400, chain: 'Hyperliquid', cg: null },
          { kind: 'crypto', sym: 'PENDLE-PT', name: 'Pendle PT sDEMO, expires Jun 24, 2027 (Base)', qty: null, usd: 4200, chain: 'Pendle', cg: null, key: 'pendle:8453:demo:pt', usdRow: true, pv: 2 },
          { kind: 'crypto', sym: 'LIGHTER', name: 'Lighter trading account', qty: null, usd: 1650, chain: 'Lighter', cg: null, key: 'lighter:acct:1', usdRow: true, pv: 2 },
          { kind: 'crypto', sym: 'LIGHTER-POOL', name: 'Lighter LLP (0.01% of the pool)', qty: null, usd: 900, chain: 'Lighter', cg: null, key: 'lighter:pool:1', usdRow: true, pv: 2 },
          { kind: 'crypto', sym: 'POLYMARKET', name: 'Polymarket: Will the home team win the final? (No)', qty: null, usd: 620, chain: 'Polymarket', cg: null, key: 'poly:demo1', usdRow: true, pv: 2 },
          { kind: 'crypto', sym: 'ZZZ', name: 'ZZZ', qty: 12000, price: 0.31, usd: 0, chain: 'Hyperliquid spot', cg: null, key: 'hl:spot:demo-zzz', pv: 3 },
          { kind: 'crypto', sym: 'CLAIM-ETH', name: 'Token name hidden (looks like an ad)', qty: 5000, usd: 0, chain: 'Base', cg: null, key: 'evm:base:demo-claim', pv: 2 }] }] },
      { id: 'wsol', kind: 'wallet', chain: 'solana', addr: 'DemoWa11etAddressForTests111111111111111', name: 'Solana wallet', syncedAt: now - 4 * 60e3, accounts: [
        { id: 'wsol:w', name: 'Solana wallet', cat: 'crypto', fromHoldings: true, holdings: [
          { kind: 'crypto', sym: 'SOL', name: 'Solana', qty: 58, usd: 0, chain: 'Solana', cg: 'solana' },
          { kind: 'crypto', sym: 'JUP', name: 'Jupiter', qty: 2200, usd: 0, chain: 'Solana', cg: 'jupiter-exchange-solana' }] }] },
      { id: 'wzec', kind: 'wallet', chain: 'zcash', addr: 't1DemoAddressForTests11111111111111', name: 'Zcash wallet', syncedAt: now - 4 * 60e3, accounts: [
        { id: 'wzec:w', name: 'Zcash wallet', cat: 'crypto', fromHoldings: true, holdings: [
          { kind: 'crypto', sym: 'ZEC', name: 'Zcash', qty: 48, usd: 0, chain: 'Zcash', cg: 'zcash' }] }] }
    ]
  };
}

function prices() {
  return { px: { hyperliquid: 31.2, ethereum: 3120, 'usd-coin': 1, solana: 142, 'jupiter-exchange-solana': 0.52, zcash: 61, bitcoin: 96000 }, ch: { hyperliquid: 3.1, ethereum: -0.8, 'usd-coin': 0, solana: 1.4, 'jupiter-exchange-solana': -2.2, zcash: 5.5 }, at: Date.now(), err: '' };
}

module.exports = { data, prices };
