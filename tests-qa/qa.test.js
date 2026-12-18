// Independent QA tests for All My Money. Mocked network only; every address here is made up.
// Run from the repo root:   node --test tests-qa/
// or against another tree:  AMM_ROOT=/path/to/repo node --test tests-qa/
// Tests whose name starts with "BUG-" encode behaviour a fix must give; they fail until it lands.
// Pricing rule (Pat, Dec 17): tokens with no reliable price (not on the CoinGecko list, or thinly traded) count as $0
// unless the user opts in. Tests below follow that rule.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = process.env.AMM_ROOT || path.resolve(__dirname, '..');
const { http } = require(path.join(ROOT, 'src/net'));
const Calc = require(path.join(ROOT, 'src/calc'));
const crypto = require(path.join(ROOT, 'src/sources/crypto'));
const schwab = require(path.join(ROOT, 'src/sources/schwab'));
const plaid = require(path.join(ROOT, 'src/sources/plaid'));
const prices = require(path.join(ROOT, 'src/sources/prices'));

/* ---------- fake network ---------- */
let routes = [], calls = [];
http.fetch = async (url, opts = {}) => {
  let body = null;
  if (opts.body) { try { body = JSON.parse(opts.body); } catch { body = opts.body; } }
  calls.push({ url, body });
  for (const r of routes) {
    if (r.match(url, body || {})) {
      const out = typeof r.reply === 'function' ? r.reply(url, body) : r.reply;
      if (out && out.__throw) throw new TypeError('fetch failed');
      const status = out && out.__status ? out.__status : 200;
      const payload = out && out.__status ? out.body : out;
      return { ok: status < 400, status, text: async () => JSON.stringify(payload ?? null) };
    }
  }
  return { ok: false, status: 404, text: async () => '{"message":"no route"}' };
};
const on = (match, reply) => routes.push({ match, reply });
const reset = () => { routes = []; calls = []; };
const DOWN = { __status: 500, body: { error: 'down' } };
const LIMIT = { __status: 429, body: { error: 'rate limited' } };

// Made-up addresses in the right formats.
const EVM = '0x00000000000000000000000000000000000000AB'; // mixed case on purpose
const EVM_LC = EVM.toLowerCase();

// Hyperliquid mock: replies keyed by request type; `dex:<name>` for HIP-3 clearinghouse states.
function hlMock(r) {
  on((u, b) => u.includes('hyperliquid.xyz/info'), (u, b) => {
    const k = b.type === 'clearinghouseState' && b.dex ? 'dex:' + b.dex : b.type;
    if (!(k in r)) return { __status: 422, body: { error: 'unmocked ' + k } };
    return r[k];
  });
}
const META = [{ tokens: [{ name: 'USDC', index: 0 }, { name: 'HYPE', index: 150 }, { name: 'MAX', index: 300 }],
  universe: [{ name: '@107', tokens: [150, 0] }, { name: '@300', tokens: [300, 0] }] },
[{ midPx: '30.0', dayNtlVlm: '1000000' }, { midPx: '0.02', dayNtlVlm: '50000' }]];

// A default-mode account shaped like the one in the 1.0.0 report (numbers made up):
// MAX on spot ~$20k, USDC in perps $60k, vault $5k, staked HYPE ~$26k.
function patLike(extra = {}) {
  return {
    userAbstraction: 'default',
    spotClearinghouseState: { balances: [{ coin: 'MAX', token: 300, total: '1000000', hold: '0' }] },
    clearinghouseState: { marginSummary: { accountValue: '60000' }, assetPositions: [] },
    spotMetaAndAssetCtxs: META,
    delegatorSummary: { delegated: '850', undelegated: '0', totalPendingWithdrawal: '16.666667', nPendingWithdrawals: 1 },
    userVaultEquities: [{ vaultAddress: '0x' + '1'.repeat(40), equity: '5000' }],
    borrowLendUserState: { tokenToState: [], health: 'healthy', healthFactor: null },
    portfolio: [['day', { accountValueHistory: [[1, '84000'], [2, '85000']] }]],
    perpDexs: [null],
    ...extra
  };
}
const walletTotal = (holdings, px = {}) => Calc.totals([{ id: 'w', accounts: [{ id: 'w:a', cat: 'crypto', fromHoldings: true, holdings }] }], px, []).total;
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

/* ================= totals ================= */
test('net worth: assets minus debt, excluded and hidden left out, live price beats stored value', () => {
  const S = [
    { id: 'm1', accounts: [{ id: 'a', cat: 'cash', value: 1000 }, { id: 'b', cat: 'debt', value: 250 }, { id: 'c', cat: 'invest', value: 9999, excluded: true }] },
    { id: 'm2', accounts: [{ id: 'd', cat: 'retire', value: 5000 }] },
    { id: 'w', accounts: [{ id: 'e', cat: 'crypto', fromHoldings: true, holdings: [
      { kind: 'crypto', sym: 'ETH', qty: 2, usd: 1, cg: 'ethereum' },       // live price used
      { kind: 'crypto', sym: 'MAX', qty: 10, usd: 7, cg: null },            // no reliable price: $0 unless opted in
      { kind: 'crypto', sym: 'JUNK', qty: 1, usd: 500, cg: null }           // hidden by the user
    ] }] }
  ];
  const t = Calc.totals(S, { ethereum: 3000 }, ['JUNK']);
  assert.strictEqual(t.by.crypto, 6000);
  assert.strictEqual(t.total, 1000 - 250 + 5000 + 6000);
  assert.strictEqual(t.src.m1, 750);
  // Opted in by hand: MAX counts at its stored value.
  const t2 = Calc.totals(S, { ethereum: 3000 }, { hidden: ['JUNK'], include: ['sym:MAX'] });
  assert.strictEqual(t2.by.crypto, 6007);
});

test('crypto table rows add up to the crypto total, each holding once, across wallets', () => {
  const w = (id, hs) => ({ id, accounts: [{ id: id + ':a', cat: 'crypto', fromHoldings: true, holdings: hs }] });
  const S = [
    w('w1', [{ kind: 'crypto', sym: 'HYPE', qty: 10, usd: 300, cg: 'hyperliquid', chain: 'Hyperliquid' }, { kind: 'crypto', sym: 'HYPE', qty: 5, usd: 150, cg: 'hyperliquid', chain: 'Hyperliquid staking' }]),
    w('w2', [{ kind: 'crypto', sym: 'HYPE', qty: 1, usd: 30, cg: 'hyperliquid', chain: 'HyperEVM' }, { kind: 'crypto', sym: 'HL-VAULTS', qty: null, usd: 5000, cg: null }])
  ];
  const px = { hyperliquid: 31 };
  const rows = Calc.cryptoHoldings(S, px, []);
  const t = Calc.totals(S, px, []);
  assert.ok(near(rows.reduce((s, r) => s + r.usd, 0), t.by.crypto, 1e-6));
  assert.strictEqual(rows.find((r) => r.sym === 'HYPE').qty, 16);
  assert.ok(near(t.by.crypto, 16 * 31 + 5000, 1e-6));
});

test('A1 allocation percentages shown add up to 100 (needs Calc.shares)', () => {
  // The renderer rounds each row on its own (Math.round(usd / total * 100)), so three equal rows show 33/33/33.
  assert.strictEqual(typeof Calc.shares, 'function', 'move the share math into Calc.shares (largest-remainder rounding) so it can be tested');
  const s = Calc.shares([100, 100, 100]);
  assert.strictEqual(s.reduce((a, b) => a + b, 0), 100);
  const s2 = Calc.shares([50, 30, 20, 0.4]);
  assert.strictEqual(s2.reduce((a, b) => a + b, 0), 100);
});

test('day keys round-trip to local midnight', () => {
  const d = new Date(2026, 11, 18, 23, 59);
  assert.strictEqual(Calc.day(d), '2026-12-18');
  assert.strictEqual(Calc.pday('2026-12-18'), new Date(2026, 11, 18).getTime());
});

/* ================= Hyperliquid ================= */
test('Hyperliquid: report-shaped account counts perps USDC, vault and staked HYPE once each; MAX shows but counts $0', async () => {
  reset(); hlMock(patLike());
  const h = await crypto.hyperliquid(EVM);
  const keys = h.map((x) => x.key).sort();
  assert.deepStrictEqual(keys, ['hl:perps', 'hl:spot:MAX', 'hl:staked', 'hl:vaults']);
  assert.ok(near(walletTotal(h), 60000 + 5000 + 866.666667 * 30, 1), 'total ' + walletTotal(h));
  // With a live CoinGecko HYPE price the staked row moves with it, still once.
  assert.ok(near(walletTotal(h, { hyperliquid: 32 }), 60000 + 5000 + 866.666667 * 32, 1));
  // Opting MAX in adds its Hyperliquid value once.
  const S = [{ id: 'w', accounts: [{ id: 'w:a', cat: 'crypto', fromHoldings: true, holdings: h }] }];
  assert.ok(near(Calc.totals(S, {}, { include: ['hl:spot:MAX'] }).total, 20000 + 60000 + 5000 + 866.666667 * 30, 1));
});

test('Hyperliquid: every request uses the lower-case address', async () => {
  reset(); hlMock(patLike());
  await crypto.hyperliquid(EVM);
  const users = calls.map((c) => c.body && c.body.user).filter(Boolean);
  assert.ok(users.length >= 7);
  assert.ok(users.every((u) => u === EVM_LC));
});

test('Hyperliquid: borrowed spot balances reduce the total', async () => {
  reset(); hlMock(patLike({ spotClearinghouseState: { balances: [{ coin: 'USDC', token: 0, total: '-1000' }, { coin: 'HYPE', token: 150, total: '100' }] }, portfolio: null, clearinghouseState: { marginSummary: { accountValue: '0' } }, delegatorSummary: null, userVaultEquities: [] }));
  const h = await crypto.hyperliquid(EVM);
  assert.ok(near(walletTotal(h), -1000 + 3000));
});

test('B1 Hyperliquid: staked HYPE is not counted twice if Hyperliquid\u2019s own total already includes it', async () => {
  // Unverified which way the API works; the docs don't say what the portfolio total covers. Either way the app must not add it twice.
  reset(); hlMock(patLike({ portfolio: [['day', { accountValueHistory: [[2, String(85000 + 866.666667 * 30)]] }]] }));
  const h = await crypto.hyperliquid(EVM);
  const rows = h.reduce((t, x) => t + (Number(x.usd) || 0), 0);
  // Every row together (MAX included) equals Hyperliquid's own total once; the counted total leaves MAX's $20k out.
  assert.ok(near(rows, 85000 + 866.666667 * 30, 5), 'rows ' + h.map((x) => x.key + '=' + Math.round(x.usd)).join(' '));
  assert.ok(near(walletTotal(h), 65000 + 866.666667 * 30, 5), 'total ' + walletTotal(h));
});

test('B2 Hyperliquid: unified account is not double counted when the mode request fails', async () => {
  reset(); hlMock(patLike({
    userAbstraction: DOWN,
    spotClearinghouseState: { balances: [{ coin: 'USDC', token: 0, total: '60000' }] },
    clearinghouseState: { marginSummary: { accountValue: '60250' }, assetPositions: [{ position: { coin: 'BTC', unrealizedPnl: '250' } }] },
    delegatorSummary: null, userVaultEquities: [],
    portfolio: [['day', { accountValueHistory: [[2, '60250']] }]]
  }));
  const h = await crypto.hyperliquid(EVM);
  assert.ok(near(walletTotal(h), 60250, 5), 'total ' + walletTotal(h));
});

test('B3 Hyperliquid: lent tokens count once even when prices moved since Hyperliquid\u2019s last total', async () => {
  // Spot USDC already includes the 60k lent out; HYPE moved 4% since the portfolio point.
  reset(); hlMock(patLike({
    spotClearinghouseState: { balances: [{ coin: 'USDC', token: 0, total: '60000' }, { coin: 'HYPE', token: 150, total: '1000' }] },
    clearinghouseState: { marginSummary: { accountValue: '0' }, assetPositions: [] },
    delegatorSummary: null, userVaultEquities: [],
    borrowLendUserState: { tokenToState: [[0, { supply: { basis: '59000', value: '60000' }, borrow: { basis: '0', value: '0' } }]] },
    portfolio: [['day', { accountValueHistory: [[2, '91200']] }]]
  }));
  const h = await crypto.hyperliquid(EVM);
  const t = walletTotal(h);
  assert.ok(t >= 89000 && t <= 92000, 'total ' + t + ', rows ' + h.map((x) => x.key + '=' + Math.round(x.usd)).join(' '));
});

test('B4 Hyperliquid part that fails is reported so the app can keep its last value', async () => {
  reset(); hlMock(patLike({ delegatorSummary: DOWN }));
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 404, body: {} });
  on((u) => u.includes('rpc.hyperliquid.xyz'), { jsonrpc: '2.0', id: 1, result: '0x0' });
  const r = await crypto.readWallet({ chain: 'evm', addr: EVM });
  assert.ok(r.warn.some((w) => /staking/i.test(w)), 'warning names staking');
  // Today the staked HYPE (~$26k) just vanishes from the total and from that day's saved history.
  const flagged = r.incomplete === true || (Array.isArray(r.failed) && r.failed.length > 0);
  assert.ok(flagged, 'readWallet must say which parts failed (e.g. r.failed = ["hl:staked"]) so syncWallet keeps their previous rows and skips the snapshot');
});

test('B5 Hyperliquid down or rate-limited is reported so the app keeps its last value', async () => {
  reset();
  on((u) => u.includes('api.hyperliquid.xyz'), LIMIT);
  on((u) => u.includes('eth.blockscout.com') && u.endsWith('/token-balances'), []);
  on((u) => u.includes('eth.blockscout.com'), { coin_balance: '39000000000000000', exchange_rate: '3000' });
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 404, body: {} });
  on((u) => u.includes('rpc.hyperliquid.xyz'), { jsonrpc: '2.0', id: 1, result: '0x0' });
  const r = await crypto.readWallet({ chain: 'evm', addr: EVM });
  assert.ok(r.warn.includes('Hyperliquid'));
  const flagged = r.incomplete === true || (Array.isArray(r.failed) && r.failed.length > 0);
  assert.ok(flagged, 'a $100k wallet must not quietly become $117 because Hyperliquid answered 429');
});

/* ================= address detection ================= */
test('address detection: supported formats', () => {
  const cases = [
    [EVM, 'evm'], [EVM_LC, 'evm'], ['  ' + EVM + '\n', 'evm'],
    ['1' + 'A'.repeat(33), 'bitcoin'], ['3' + 'J'.repeat(33), 'bitcoin'],
    ['bc1q' + 'q'.repeat(38), 'bitcoin'], ['bc1p' + 'p'.repeat(58), 'bitcoin'],
    ['t1' + 'K'.repeat(33), 'zcash'], ['t3' + 'V'.repeat(33), 'zcash'],
    ['zs1' + 'z'.repeat(75), 'zcash-shielded'], ['u1' + 'q'.repeat(100), 'zcash-shielded'],
    ['7' + 'x'.repeat(43), 'solana'], ['9' + 'W'.repeat(42), 'solana']
  ];
  for (const [a, want] of cases) assert.strictEqual(Calc.detect(a).chain, want, a);
});

test('address detection: bad input gets a message and no chain', () => {
  for (const a of ['', '0x123', '0x' + 'g'.repeat(40), 'hello world', 'bc1' + 'b'.repeat(5)]) {
    const d = Calc.detect(a);
    assert.strictEqual(d.chain, null, a);
    if (a) assert.ok(d.msg.length > 0, a);
  }
});

test('C1 address detection: Litecoin, Tron and Dogecoin addresses are not labelled Solana', () => {
  for (const a of ['L' + 'c'.repeat(33), 'T' + 'J'.repeat(33), 'D' + 'H'.repeat(33)]) assert.notStrictEqual(Calc.detect(a).chain, 'solana', a);
});

/* ================= other sources: failure paths ================= */
test('Bitcoin: falls back to Blockstream when mempool.space rate-limits', async () => {
  reset();
  on((u) => u.includes('mempool.space'), LIMIT);
  on((u) => u.includes('blockstream.info'), { chain_stats: { funded_txo_sum: 150000000, spent_txo_sum: 50000000 }, mempool_stats: {} });
  const h = await crypto.bitcoin('bc1q' + 'q'.repeat(38));
  assert.strictEqual(h[0].qty, 1);
});

test('Bitcoin and Zcash: a dead API throws (the app then keeps the last good value and shows the error)', async () => {
  reset();
  on((u) => u.includes('mempool.space') || u.includes('blockstream.info'), DOWN);
  on((u) => u.includes('blockchair.com'), { __status: 430, body: { context: { error: 'limit' } } });
  await assert.rejects(crypto.bitcoin('bc1q' + 'q'.repeat(38)));
  await assert.rejects(crypto.zcash('t1' + 'K'.repeat(33)));
});

test('Solana: RPC error throws', async () => {
  reset();
  on((u) => u.includes('solana.com'), { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'rate limited' } });
  await assert.rejects(crypto.solana('7' + 'x'.repeat(43)), /rate limited/);
});

test('D1 Solana: tokens are not silently dropped when the Jupiter price lookup fails', async () => {
  reset();
  const OWNER = '7' + 'x'.repeat(43);
  on((u, b) => b.method === 'getBalance', { jsonrpc: '2.0', id: 1, result: { value: 2e9 } });
  on((u, b) => b.method === 'getTokenAccountsByOwner' && b.params[1].programId.startsWith('Tokenkeg'), { jsonrpc: '2.0', id: 2, result: { value: [{ account: { data: { parsed: { info: { mint: 'MintAAAA', tokenAmount: { uiAmountString: '5000' } } } } } }] } });
  on((u, b) => b.method === 'getTokenAccountsByOwner', { jsonrpc: '2.0', id: 3, result: { value: [] } });
  on((u, b) => b.method === 'getProgramAccounts', { jsonrpc: '2.0', id: 4, result: [] });
  on((u) => u.includes('jup.ag'), DOWN);
  const r = await crypto.solana(OWNER);
  assert.ok(r.holdings.some((h) => h.sym === 'SOL'));
  assert.ok(r.warn.length > 0, 'Jupiter failing must show a warning instead of dropping every SPL token from the total');
});

test('CoinGecko rate limit surfaces as status 429', async () => {
  reset();
  on((u) => u.includes('coingecko.com'), LIMIT);
  await assert.rejects(prices.spot(['bitcoin']), (e) => e.status === 429);
});

test('Schwab: expired weekly sign-in and refused refresh ask for sign-in; server errors do not', async () => {
  reset();
  const keys = { appKey: 'k', appSecret: 's' };
  const now = 1_800_000_000_000;
  await assert.rejects(schwab.accessToken(keys, { refresh_token: 'r', access_token: 'a', expires_at: now - 1, refresh_expires_at: now - 1 }, () => {}, now), (e) => e.needsLogin === true);
  on((u) => u.endsWith('/v1/oauth/token'), { __status: 401, body: { error: 'invalid_client' } });
  await assert.rejects(schwab.accessToken(keys, { refresh_token: 'r', expires_at: now - 1, refresh_expires_at: now + 1e9 }, () => {}, now), (e) => e.needsLogin === true);
  reset();
  on((u) => u.endsWith('/v1/oauth/token'), DOWN);
  await assert.rejects(schwab.accessToken(keys, { refresh_token: 'r', expires_at: now - 1, refresh_expires_at: now + 1e9 }, () => {}, now), (e) => !e.needsLogin);
});

test('Schwab: account value is the liquidation value, positions do not add on top', () => {
  const accts = schwab.mapAccounts([{ securitiesAccount: { accountNumber: '12345678', type: 'MARGIN', currentBalances: { liquidationValue: 10500, cashBalance: 500 }, positions: [{ longQuantity: 10, marketValue: 10000, instrument: { symbol: 'VOO' } }] }, aggregatedBalance: { liquidationValue: 10500 } }]);
  const t = Calc.totals([{ id: 's', accounts: accts.map((a) => ({ ...a, cat: a.guessCat })) }], {}, []);
  assert.strictEqual(t.total, 10500);
});

test('Plaid: cards subtract, login-required errors ask to reconnect', async () => {
  const accts = plaid.mapAccounts([{ account_id: 'x1', type: 'depository', subtype: 'checking', balances: { current: 2000 } }, { account_id: 'x2', type: 'credit', subtype: 'credit card', balances: { current: 300 } }], [], []);
  const t = Calc.totals([{ id: 'p', accounts: accts.map((a) => ({ ...a, cat: a.guessCat })) }], {}, []);
  assert.strictEqual(t.total, 1700);
  reset();
  on((u) => u.endsWith('/accounts/get'), { __status: 400, body: { error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'login required' } });
  await assert.rejects(plaid.fetchAccounts({ clientId: 'c', secret: 's', env: 'sandbox' }, 'tok', 'bank'), (e) => e.needsLogin === true);
});

/* ================= $0 rule for unpriced tokens (Pat, Dec 17) ================= */
const wallet = (holdings) => [{ id: 'w', name: 'Wallet', accounts: [{ id: 'w:a', cat: 'crypto', fromHoldings: true, holdings }] }];
const MAXROW = { kind: 'crypto', key: 'hl:spot:MAX', sym: 'MAX', name: 'MAX', qty: 1000000, usd: 20000, cg: null, chain: 'Hyperliquid' };
const ETHROW = { kind: 'crypto', key: 'Ethereum:native', sym: 'ETH', name: 'Ether', qty: 1, usd: 3000, cg: 'ethereum', chain: 'Ethereum' };

test('$0 rule: an unpriced token is listed with a reason, left out of totals and of the crypto table', () => {
  const S = wallet([MAXROW, ETHROW]);
  const v = { hidden: [], include: [], liq: null };
  assert.strictEqual(Calc.totals(S, { ethereum: 3000 }, v).total, 3000);
  const U = Calc.unpricedHoldings(S, { ethereum: 3000 }, v);
  assert.strictEqual(U.length, 1);
  assert.strictEqual(U[0].key, 'hl:spot:MAX');
  assert.strictEqual(U[0].included, false);
  assert.strictEqual(U[0].usd, 0);
  assert.ok(U[0].reason && U[0].reason.length > 5);
  assert.deepStrictEqual(Calc.cryptoHoldings(S, { ethereum: 3000 }, v).map((r) => r.sym), ['ETH']);
});

test('$0 rule: opting a token in by hand counts it once, everywhere, and it stays in the list as included', () => {
  const S = wallet([MAXROW, ETHROW]);
  const v = { hidden: [], include: ['hl:spot:MAX'], liq: null };
  assert.strictEqual(Calc.totals(S, { ethereum: 3000 }, v).total, 23000);
  const U = Calc.unpricedHoldings(S, { ethereum: 3000 }, v);
  assert.strictEqual(U[0].included, true);
  assert.strictEqual(U[0].usd, 20000);
  const rows = Calc.cryptoHoldings(S, { ethereum: 3000 }, v);
  assert.ok(near(rows.reduce((t, r) => t + r.usd, 0), 23000, 1e-6), 'crypto table matches the total');
  // Including another key does not include MAX.
  assert.strictEqual(Calc.totals(S, { ethereum: 3000 }, { include: ['hl:spot:OTHER'] }).total, 3000);
});

test('$0 rule: a listed coin that trades thinly is $0; a liquid one, a stablecoin and dollar rows always count', () => {
  const PURR = { kind: 'crypto', key: 'hl:spot:PURR', sym: 'PURR', qty: 1000, usd: 200, cg: 'purr-2' };
  const USDC = { kind: 'crypto', key: 'hl:spot:USDC', sym: 'USDC', qty: 500, usd: 500, cg: 'usd-coin' };
  const VAULT = { kind: 'crypto', key: 'hl:vaults', sym: 'HL-VAULTS', qty: null, usd: 5000, cg: null };
  const PERPS = { kind: 'crypto', key: 'hl:perps', sym: 'USDC', qty: null, usd: 60000, cg: null, usdRow: true };
  const S = wallet([PURR, USDC, VAULT, PERPS]);
  const px = { 'purr-2': 0.2, 'usd-coin': 1 };
  const thin = { liq: { 'purr-2': { vol: 5e5, mcap: 5e7 }, 'usd-coin': { vol: 0, mcap: 0 } } };
  assert.strictEqual(Calc.totals(S, px, thin).total, 500 + 5000 + 60000);
  assert.match(Calc.unpricedHoldings(S, px, thin)[0].reason, /[Tt]hin/);
  const deep = { liq: { 'purr-2': { vol: 2e6, mcap: 2e7 } } };
  assert.strictEqual(Calc.totals(S, px, deep).total, 200 + 500 + 5000 + 60000);
  const smallCap = { liq: { 'purr-2': { vol: 2e6, mcap: 5e6 } } };
  assert.strictEqual(Calc.totals(S, px, smallCap).total, 500 + 5000 + 60000);
});

test('$0 rule: older callers that pass a hidden list still apply it (no way to count an unpriced token by accident)', () => {
  const S = wallet([MAXROW]);
  assert.strictEqual(Calc.totals(S, {}, []).total, 0);
  assert.strictEqual(Calc.totals(S, {}, undefined).total, 0);
  assert.strictEqual(Calc.accountValue(S[0].accounts[0], {}), 0);
});

test('allocation shares: debt and losses get no share, the rest add to 100', () => {
  const s = Calc.shares([1, 1, 1, -5, 0]);
  assert.strictEqual(s[3], null); assert.strictEqual(s[4], null);
  assert.strictEqual(s.filter((x) => x != null).reduce((a, b) => a + b, 0), 100);
  assert.deepStrictEqual(Calc.shares([0, 0]), [null, null]);
});

/* ================= keeping last values ================= */
const { carryForward } = require(path.join(ROOT, 'src/carry'));

test('carry: a failed Hyperliquid read keeps its last rows, marked stale, and fresh rows win', () => {
  const prev = [{ key: 'hl:staked', usd: 26000 }, { key: 'hl:perps', usd: 60000 }, { key: 'Ethereum:native', usd: 3000 }];
  const fresh = [{ key: 'Ethereum:native', usd: 3100 }];
  const r = carryForward(prev, fresh, ['hl:'], 111, true);
  assert.strictEqual(r.holdings.length, 3);
  assert.strictEqual(r.holdings.find((h) => h.key === 'Ethereum:native').usd, 3100);
  assert.ok(r.carried.every((h) => h.stale && h.staleAt === 111));
  assert.strictEqual(r.unknown, false);
});

test('carry: a part that failed with no last value, on a wallet never read in full, is unknown (no history written)', () => {
  const r = carryForward([], [{ key: 'Ethereum:native', usd: 1 }], ['hl:'], null, false);
  assert.strictEqual(r.unknown, true);
  assert.strictEqual(carryForward([], [], ['hl:'], null, true).unknown, false);
});

test('a saved wallet whose network does not match its address is refused', async () => {
  reset();
  await assert.rejects(crypto.readWallet({ chain: 'solana', addr: EVM }), /network/);
});

test('scam-looking token names and tickers are replaced', () => {
  assert.strictEqual(crypto.clean('Visit usdc-claim.xyz to claim', 'X'), 'X');
  assert.strictEqual(crypto.clean('Hyperliquid', 'X'), 'Hyperliquid');
});

/* ================= found in the 1.1.0 review ================= */
test('BUG-E1 a token that copies a known ticker (fake USDT) is not valued at the real coin\u2019s price', async () => {
  // Airdropped fakes often use USDT/USDC/ETH as their ticker. Alchemy gives them no price, the app keeps them because the
  // ticker is on the CoinGecko list, and then values each one at CoinGecko's real price.
  reset();
  on((u) => u.includes('alchemy.com'), (u, b) => ({ data: { tokens: b.addresses[0].networks.includes('eth-mainnet') ? [
    { network: 'eth-mainnet', tokenAddress: '0x' + '9'.repeat(40), tokenBalance: '0x' + (5000000n * 10n ** 6n).toString(16), tokenMetadata: { symbol: 'USDT', decimals: 6, name: 'Tether USD' }, tokenPrices: [] }
  ] : [] } }));
  const r = await crypto.evmAlchemy(EVM, 'made-up-key');
  const t = walletTotal(r.holdings, { tether: 1 });
  assert.ok(t < 1000, 'a fake USDT contract adds $' + t + ' to net worth');
});

test('BUG-E2 an Ethereum-network part that fails keeps its last value instead of dropping out of the total', async () => {
  reset();
  on((u) => u.includes('arbitrum.blockscout.com'), DOWN);
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 404, body: {} });
  on((u) => u.includes('rpc.hyperliquid.xyz'), { jsonrpc: '2.0', id: 1, result: '0x0' });
  hlMock({ ...patLike(), spotClearinghouseState: { balances: [] }, clearinghouseState: { marginSummary: { accountValue: '0' } }, delegatorSummary: null, userVaultEquities: [], portfolio: null });
  const r = await crypto.readWallet({ chain: 'evm', addr: EVM });
  assert.ok(r.warn.includes('Arbitrum'), 'warns');
  const prev = [{ key: 'Arbitrum:native', sym: 'ETH', usd: 12000 }];
  const kept = carryForward(prev, r.holdings, r.failed || [], 1, true);
  assert.ok(kept.holdings.some((h) => h.key === 'Arbitrum:native'), 'Arbitrum\u2019s $12k vanishes from the total and from that day\u2019s history');
});

test('BUG-E1 (Blockscout) a fake USDT that trades at a fraction of a cent is valued at its own price, not $1', async () => {
  reset();
  on((u) => u.includes('eth.blockscout.com') && u.endsWith('/token-balances'), [
    { value: String(5000000n * 10n ** 6n), token: { type: 'ERC-20', symbol: 'USDT', name: 'Tether USD', decimals: '6', exchange_rate: '0.00001', address_hash: '0x' + '9'.repeat(40) } }
  ]);
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 404, body: {} });
  const r = await crypto.evmBlockscout(EVM);
  const t = walletTotal(r.holdings, { tether: 1 });
  assert.ok(t < 1000, 'Blockscout prices it at $50 in total, the app counts $' + t);
});

/* ================= round 3: fixes for E1 and E2, and update signatures ================= */
test('E1 a real USDC contract on the list still counts at $1, and the same ticker at another contract does not', async () => {
  reset();
  const REAL = '0xA0b86991c6218b36c1d19d4a2e9eB0cE3606eB48'; // Ethereum USDC, a public contract
  on((u) => u.includes('eth.blockscout.com') && u.endsWith('/token-balances'), [
    { value: String(1000n * 10n ** 6n), token: { type: 'ERC-20', symbol: 'USDC', name: 'USD Coin', decimals: '6', exchange_rate: '1.0', address_hash: REAL } },
    { value: String(1000n * 10n ** 6n), token: { type: 'ERC-20', symbol: 'USDC', name: 'USD Coin', decimals: '6', exchange_rate: '1.0', address_hash: '0x' + '8'.repeat(40) } }
  ]);
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 404, body: {} });
  const r = await crypto.evmBlockscout(EVM);
  const S = wallet(r.holdings);
  assert.strictEqual(Calc.totals(S, { 'usd-coin': 1 }, { px: { 'usd-coin': 1 } }).total, 1000);
  const U = Calc.unpricedHoldings(S, { 'usd-coin': 1 }, { px: { 'usd-coin': 1 } });
  assert.strictEqual(U.length, 1);
  assert.ok(U[0].key.endsWith('8'.repeat(40)));
});

test('E1 a listed coin whose own price is far from the real one is treated as a copy', () => {
  const COPY = { kind: 'crypto', key: 'hl:spot:HYPE', sym: 'HYPE', qty: 100, price: 3, usd: 300, cg: 'hyperliquid' };
  const S = wallet([COPY]);
  const v = { px: { hyperliquid: 30 } };
  assert.strictEqual(Calc.totals(S, { hyperliquid: 30 }, v).total, 0);
  assert.match(Calc.unpricedHoldings(S, { hyperliquid: 30 }, v)[0].reason, /copy|match/i);
  // Within the band it counts at the live price.
  assert.strictEqual(Calc.totals(wallet([{ ...COPY, price: 29 }]), { hyperliquid: 30 }, v).total, 3000);
});

test('E2 an Alchemy network error keeps that network\u2019s last values', async () => {
  reset();
  on((u) => u.includes('alchemy.com'), (u, b) => ({ data: { tokens: [] }, error: b.addresses[0].networks.includes('arb-mainnet') ? { partialErrors: [{ network: 'arb-mainnet', message: 'timeout' }] } : undefined }));
  const r = await crypto.evmAlchemy(EVM, 'made-up-key');
  assert.ok(r.warn.includes('Arbitrum'));
  const kept = carryForward([{ key: 'arb-mainnet:native', usd: 12000 }, { key: 'eth-mainnet:native', usd: 50 }], r.holdings, r.failed || [], 1, true);
  assert.deepStrictEqual(kept.holdings.map((h) => h.key), ['arb-mainnet:native'], 'Arbitrum kept stale; Ethereum read fine and holds nothing now');
});

test('E2 a HyperEVM read that fails keeps the last HYPE balance there', async () => {
  reset();
  on((u) => u.includes('rpc.hyperliquid.xyz'), DOWN);
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 404, body: {} });
  hlMock({ ...patLike(), spotClearinghouseState: { balances: [] }, clearinghouseState: { marginSummary: { accountValue: '0' } }, delegatorSummary: null, userVaultEquities: [], portfolio: null });
  const r = await crypto.readWallet({ chain: 'evm', addr: EVM });
  const kept = carryForward([{ key: 'hyperevm:native', usd: 300 }], r.holdings, r.failed || [], 1, true);
  assert.ok(kept.holdings.some((h) => h.key === 'hyperevm:native' && h.stale));
});

test('updates: only a manifest signed with a listed key, for this app, a newer version and this exact file, is accepted', () => {
  const nodeCrypto = require('node:crypto');
  const sig = require(path.join(ROOT, 'src/updatesig'));
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ed25519'); // made up for the test
  const other = nodeCrypto.generateKeyPairSync('ed25519');
  const keys = [{ spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }];
  const file = { name: 'All-My-Money-Setup-1.2.0.exe', size: 1234, sha512: 'abc' };
  const mk = (o = {}) => sig.manifest({ version: '1.2.0', file: file.name, size: 1234, sha512: 'abc', ...o });
  const sign = (t, k = privateKey) => nodeCrypto.sign(null, Buffer.from(t), k).toString('base64');
  const v = (manifestText, sigB64, extra = {}) => sig.verifyRelease({ manifestText, sigB64, keys, file, version: '1.2.0', current: '1.1.0', ...extra });
  assert.strictEqual(v(mk(), sign(mk())), null);
  assert.ok(v(mk(), sign(mk(), other.privateKey)), 'another key is refused');
  assert.ok(v(mk(), sign(mk()), { keys: [] }), 'no key: every update refused');
  assert.ok(v(mk(), ''), 'no signature refused');
  assert.ok(v(mk({ sha512: 'zzz' }), sign(mk({ sha512: 'zzz' }))), 'checksum must match the file');
  assert.ok(v(mk({ size: 1 }), sign(mk({ size: 1 }))), 'size must match');
  assert.ok(v(mk(), sign(mk()), { current: '1.2.0' }), 'same version refused');
  assert.ok(v(mk({ version: '1.0.0' }), sign(mk({ version: '1.0.0' })), { version: '1.0.0' }), 'downgrade refused');
  const tampered = mk().replace('1234', '1235');
  assert.ok(v(tampered, sign(mk())), 'edited manifest refused');
});

test('rows saved by an older version: a ticker-priced token is $0 until re-read; coins, BTC, ZEC and Hyperliquid rows still count', () => {
  const old = (key, sym, cg, qty, usd) => ({ kind: 'crypto', key, sym, cg, qty, usd }); // no pv: saved before 1.1.0
  const px = { tether: 1, ethereum: 3000, bitcoin: 100000, zcash: 50, hyperliquid: 30 };
  const S = wallet([
    old('Ethereum:0x' + '9'.repeat(40), 'USDT', 'tether', 5e6, 0), // fake USDT saved by 1.0.x
    old('Ethereum:native', 'ETH', 'ethereum', 1, 0),
    old('btc:bc1made-up', 'BTC', 'bitcoin', 0.1, 0),
    old('zec:shielded', 'ZEC', 'zcash', 10, 0),
    old('hl:staked', 'HYPE', 'hyperliquid', 100, 0)
  ]);
  const t = Calc.totals(S, px, { px }).total;
  assert.ok(near(t, 3000 + 10000 + 500 + 3000, 1e-6), 'total ' + t);
  // A fresh read (pv 2) of a real listed contract counts again.
  assert.strictEqual(Calc.totals(wallet([{ ...old('Ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'USDC', 'usd-coin', 10, 10), pv: 2 }]), { 'usd-coin': 1 }, {}).total, 10);
});

test('redirects: refused everywhere except one hop from this app\u2019s GitHub release files to GitHub\u2019s file host', async () => {
  const { req } = require(path.join(ROOT, 'src/net'));
  const saved = http.fetch;
  const seen = [];
  const resp = (status, body, loc) => ({ ok: status < 400, status, headers: { get: (k) => (k.toLowerCase() === 'location' ? loc : null) }, text: async () => body });
  const REL = 'https://github.com/patjaeg/all-my-money/releases/download/v1.2.0/All-My-Money-Setup-1.2.0.exe.manifest.json';
  const ASSET = 'https://release-assets.githubusercontent.com/github-production-release-asset/123/abc';
  http.fetch = async (u, o) => {
    seen.push({ u, o });
    if (u === REL) return resp(302, '', ASSET);
    if (u === ASSET) return resp(200, '{"ok":1}');
    if (u.includes('coingecko')) return resp(301, '', 'https://evil.example/x');
    if (u.includes('plaid.com')) return resp(307, '', 'https://evil.example/steal');
    return resp(404, '');
  };
  try {
    assert.strictEqual(await req(REL, { raw: true }), '{"ok":1}');
    const hop = seen.find((s) => s.u === ASSET).o;
    assert.strictEqual(hop.method, 'GET');
    assert.ok(!hop.body && !(hop.headers && hop.headers.Authorization), 'the hop carries no body or credentials');
    assert.ok(seen.every((s) => s.o.redirect === 'manual'), 'every request asks not to follow redirects by itself');
    await assert.rejects(req(ASSET, { raw: true }), /redirect/i, 'the file host is not allowed as a first request');
    await assert.rejects(req('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd'), /Blocked/);
    seen.length = 0;
    await assert.rejects(req('https://production.plaid.com/accounts/get', { method: 'POST', json: { secret: 'made-up' } }), /Blocked/);
    assert.ok(!seen.some((s) => s.u.includes('evil.example')), 'the Plaid secret is never sent on');
  } finally { http.fetch = saved; }
});
