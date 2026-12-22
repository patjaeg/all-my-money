// Plain Node tests with a fake network. Run: node test/run.js
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { http } = require('../src/net');
const Calc = require('../src/calc');
const crypto = require('../src/sources/crypto');
const schwab = require('../src/sources/schwab');
const plaid = require('../src/sources/plaid');
const prices = require('../src/sources/prices');
const { createStore } = require('../src/store');

let routes = [], calls = [];
http.fetch = async (url, opts = {}) => {
  const body = opts.body ? (() => { try { return JSON.parse(opts.body); } catch { return opts.body; } })() : null;
  calls.push({ url, body, headers: opts.headers });
  for (const r of routes) {
    if (r.match(url, body)) {
      const out = typeof r.reply === 'function' ? r.reply(url, body) : r.reply;
      const status = out && out.__status ? out.__status : 200;
      const payload = out && out.__status ? out.body : out;
      return { ok: status < 400, status, text: async () => JSON.stringify(payload) };
    }
  }
  return { ok: false, status: 404, text: async () => '{"message":"no route"}' };
};
const on = (match, reply) => routes.push({ match, reply });
const reset = () => { routes = []; calls = []; };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/* ---------- address detection ---------- */
test('detects chains from address format', () => {
  assert.strictEqual(Calc.detect('0x' + 'a'.repeat(40)).chain, 'evm');
  assert.strictEqual(Calc.detect('bc1qtestaddressqqqqqqqqqqqqqqqqqqqqqqqqqq').chain, 'bitcoin');
  assert.strictEqual(Calc.detect('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa').chain, 'bitcoin');
  assert.strictEqual(Calc.detect('t1DemoAddressForTests11111111111111').chain, 'zcash');
  assert.strictEqual(Calc.detect('zs1demoaddressfortestsdemoaddressfortestsdemoaddressfortestsdemoaddressfortests').chain, 'zcash-shielded');
  assert.strictEqual(Calc.detect('DemoWa11etAddressForTests111111111111111').chain, 'solana');
  assert.strictEqual(Calc.detect('0x123').chain, null);
});

/* ---------- Hyperliquid ---------- */
test('reads Hyperliquid spot, perps, staking and vaults', async () => {
  reset();
  on((u, b) => b && b.type === 'userAbstraction', 'default');
  on((u, b) => b && b.type === 'perpDexs', [null]);
  on((u, b) => u.includes('hyperliquid.xyz/info') && b.type === 'spotClearinghouseState', { balances: [{ coin: 'USDC', token: 0, total: '100.5', hold: '0' }, { coin: 'HYPE', token: 150, total: '812.5', hold: '0' }, { coin: 'DUST', token: 999, total: '0', hold: '0' }] });
  on((u, b) => b && b.type === 'clearinghouseState', { marginSummary: { accountValue: '1523.4' }, assetPositions: [{ position: { coin: 'BTC', szi: '0.1' } }] });
  on((u, b) => b && b.type === 'spotMetaAndAssetCtxs', [{ tokens: [{ name: 'USDC', index: 0 }, { name: 'HYPE', index: 150 }], universe: [{ name: 'PURR/USDC', tokens: [1, 0], index: 0 }, { name: '@107', tokens: [150, 0], index: 107 }] }, [{ midPx: '0.2' }, { midPx: '31.5' }]]);
  on((u, b) => b && b.type === 'delegatorSummary', { delegated: '300.0', undelegated: '10', totalPendingWithdrawal: '0' });
  on((u, b) => b && b.type === 'userVaultEquities', [{ vaultAddress: '0xabc', equity: '250.25' }]);
  const h = await crypto.hyperliquid('0x' + '1'.repeat(40));
  const by = Object.fromEntries(h.map((x) => [x.key, x]));
  assert.strictEqual(by['hl:spot:USDC'].qty, 100.5);
  assert.strictEqual(by['hl:spot:HYPE'].price, 31.5);
  assert.strictEqual(by['hl:spot:HYPE'].cg, 'hyperliquid');
  assert.ok(!by['hl:spot:DUST']);
  assert.strictEqual(by['hl:perps'].usd, 1523.4);
  assert.strictEqual(by['hl:staked'].qty, 310);
  assert.strictEqual(by['hl:vaults'].usd, 250.25);
});

test('counts staking, vaults, other perp exchanges and non-USDC pairs; asks with the lower-case address', async () => {
  reset();
  const A = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
  const meta = [{ tokens: [{ name: 'USDC', index: 0 }, { name: 'HYPE', index: 150 }, { name: 'AAA', index: 300 }, { name: 'USDT0', index: 268 }, { name: 'FOO', index: 400 }],
    universe: [{ name: '@107', tokens: [150, 0] }, { name: '@300', tokens: [300, 0] }, { name: '@166', tokens: [268, 0] }, { name: '@400', tokens: [400, 268] }] },
    [{ midPx: '30.0', dayNtlVlm: '1000000' }, { midPx: '0.02', dayNtlVlm: '5000' }, { midPx: '1.0', dayNtlVlm: '900000' }, { midPx: '2.0', dayNtlVlm: '100' }]];
  on((u, b) => b && b.user && b.user !== A.toLowerCase(), { __status: 422, body: { error: 'Failed to deserialize' } });
  on((u, b) => b.type === 'userAbstraction', 'default');
  on((u, b) => b.type === 'spotClearinghouseState', { balances: [{ coin: 'AAA', token: 300, total: '500000' }, { coin: 'FOO', token: 400, total: '10' }] });
  on((u, b) => b.type === 'clearinghouseState' && b.dex === 'xyz', { marginSummary: { accountValue: '1500' }, assetPositions: [] });
  on((u, b) => b.type === 'clearinghouseState', { marginSummary: { accountValue: '40000' }, assetPositions: [] });
  on((u, b) => b.type === 'spotMetaAndAssetCtxs', meta);
  on((u, b) => b.type === 'delegatorSummary', { delegated: '400', undelegated: '0', totalPendingWithdrawal: '12.5' });
  on((u, b) => b.type === 'userVaultEquities', [{ vaultAddress: '0xdf13', equity: '3000.25' }]);
  on((u, b) => b.type === 'borrowLendUserState', { tokenToState: [], health: 'healthy', healthFactor: null });
  on((u, b) => b.type === 'portfolio', [['day', { accountValueHistory: [[1, '31000'], [2, '56875.25']] }], ['perpDay', { accountValueHistory: [[2, '41500']] }]]);
  on((u, b) => b.type === 'perpDexs', [null, { name: 'xyz' }]);
  const h = await crypto.hyperliquid(A);
  const by = Object.fromEntries(h.map((x) => [x.key, x]));
  assert.strictEqual(by['hl:spot:AAA'].usd, 10000);
  assert.strictEqual(by['hl:spot:FOO'].price, 2, 'FOO priced through its USDT0 pair');
  assert.strictEqual(by['hl:perps'].usd, 41500, 'main and xyz perps');
  assert.strictEqual(by['hl:vaults'].usd, 3000.25);
  assert.strictEqual(by['hl:staked'].qty, 412.5);
  assert.strictEqual(by['hl:staked'].usd, 412.5 * 30);
  assert.ok(!by['hl:other'], 'listed rows already match Hyperliquid\u2019s total');
  assert.deepStrictEqual(h.warn, []);
  const t = Calc.totals([{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }], {}, []);
  assert.ok(Math.abs(t.total - (41500 + 3000.25 + 12375)) < 1, 'AAA and FOO have no reliable price, so they count as $0: ' + t.total);
  assert.strictEqual(Calc.unpricedHoldings([{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }], {}, []).length, 2);
});

// A typical spot, staking and vault account (made-up amounts): no perps, spot USDC, HYPE, UBTC, UZEC and an
// airdropped token, HYPE both delegated and undelegated in staking, one vault, and Hyperliquid's own total.
test('a typical Hyperliquid account counts each dollar once and the airdrop as $0', async () => {
  reset();
  const meta = [{ tokens: [{ name: 'USDC', index: 0 }, { name: 'HYPE', index: 150 }, { name: 'UBTC', index: 197, tokenId: '0x8f254b963e8468305d409b33aa137c67' }, { name: 'UZEC', index: 260, tokenId: '0x1c994ad3381d31c86c8c2d74ed89a365' }, { name: 'MAX', index: 500, tokenId: '0x' + 'ab'.repeat(16) }],
    universe: [{ name: '@107', tokens: [150, 0] }, { name: '@142', tokens: [197, 0] }, { name: '@200', tokens: [260, 0] }, { name: '@300', tokens: [500, 0] }] },
    [{ midPx: '50.0', dayNtlVlm: '90000000' }, { midPx: '100000', dayNtlVlm: '5000000' }, { midPx: '400', dayNtlVlm: '800000' }, { midPx: '0.004', dayNtlVlm: '1200' }]];
  on((u, b) => b.type === 'userAbstraction', null);
  on((u, b) => b.type === 'spotClearinghouseState', { balances: [
    { coin: 'USDC', token: 0, hold: '0.0', total: '10000.5' }, { coin: 'HYPE', token: 150, hold: '0.0', total: '100' },
    { coin: 'UBTC', token: 197, hold: '0.0', total: '0.001' }, { coin: 'UZEC', token: 260, hold: '0.0', total: '5' },
    { coin: 'MAX', token: 500, hold: '0.0', total: '2000000', entryNtl: '0.0' }] });
  on((u, b) => b.type === 'clearinghouseState', { marginSummary: { accountValue: '0.0' }, withdrawable: '0.0', assetPositions: [] });
  on((u, b) => b.type === 'spotMetaAndAssetCtxs', meta);
  on((u, b) => b.type === 'delegatorSummary', { delegated: '60', undelegated: '40', totalPendingWithdrawal: '0.0', nPendingWithdrawals: 0 });
  on((u, b) => b.type === 'userVaultEquities', [{ vaultAddress: '0x' + '1'.repeat(40), equity: '2500.0' }]);
  on((u, b) => b.type === 'borrowLendUserState', { tokenToState: [] });
  // Spot without the airdrop (10000.5 + 5000 + 100 + 2000) + staked (100 * 50) + vault 2500.
  on((u, b) => b.type === 'portfolio', [['day', { accountValueHistory: [[1, '24000'], [2, '24600.5']] }], ['allTime', { accountValueHistory: [[2, '24600.5']] }]]);
  on((u, b) => b.type === 'perpDexs', [null]);
  const h = await crypto.hyperliquid('0x' + '7'.repeat(40));
  const by = Object.fromEntries(h.map((x) => [x.key, x]));
  assert.strictEqual(by['hl:staked'].qty, 100, 'delegated plus undelegated, once');
  assert.strictEqual(by['hl:spot:UZEC'].cg, 'zcash', 'UZEC is priced as Zcash');
  assert.ok(!by['hl:perps'], 'an empty perps account adds nothing');
  assert.deepStrictEqual(h.warn, [], 'the listed rows match Hyperliquid\u2019s own total: ' + h.warn);
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  const liq = { hyperliquid: { vol: 2e8, mcap: 1e10 }, bitcoin: { vol: 3e10, mcap: 2e12 }, zcash: { vol: 9e7, mcap: 6e9 }, 'usd-coin': { vol: 5e9, mcap: 7e10 } };
  const px = { hyperliquid: 50, bitcoin: 100000, zcash: 400, 'usd-coin': 1 };
  const view = { hidden: [], include: [], liq };
  const t = Calc.totals(S, px, view);
  assert.ok(Math.abs(t.total - 24600.5) < 0.01, 'total is each dollar once: ' + t.total);
  const U = Calc.unpricedHoldings(S, px, view);
  assert.deepStrictEqual(U.map((u) => u.sym), ['MAX']);
  assert.ok(!Calc.cryptoHoldings(S, px, view).some((r) => r.sym === 'MAX'), 'MAX is not in the coins table or allocation');
  // The user can still choose to count it, at the price the source gave.
  const t2 = Calc.totals(S, px, { ...view, include: ['hl:spot:MAX'] });
  assert.ok(Math.abs(t2.total - (24600.5 + 8000)) < 0.01, 'included at its own price: ' + t2.total);
  // A listed coin that trades thinly on CoinGecko also counts as $0.
  const t3 = Calc.totals(S, px, { ...view, liq: { ...liq, zcash: { vol: 50000, mcap: 6e9 } } });
  assert.ok(Math.abs(t3.total - (24600.5 - 2000)) < 0.01, 'thin trading means $0: ' + t3.total);
});

test('a part that fails keeps its last value, marked stale, and never lowers the total', () => {
  const { carryForward } = require('../src/carry');
  const prev = [{ key: 'hl:spot:USDC', sym: 'USDC', usd: 100 }, { key: 'hl:staked', sym: 'HYPE', name: 'Staked HYPE', qty: 10, usd: 500 }, { key: 'sol:abc', sym: 'JUP', usd: 50 }];
  const fresh = [{ key: 'hl:spot:USDC', sym: 'USDC', usd: 120 }];
  const r = carryForward(prev, fresh, ['hl:staked'], 1000, true);
  assert.deepStrictEqual(r.holdings.map((h) => [h.key, h.usd, !!h.stale]), [['hl:spot:USDC', 120, false], ['hl:staked', 500, true]]);
  assert.strictEqual(r.holdings[1].staleAt, 1000);
  assert.strictEqual(r.unknown, false);
  // All of Hyperliquid failing keeps every Hyperliquid row.
  const r2 = carryForward(prev, [], ['hl:'], 1000, true);
  assert.deepStrictEqual(r2.holdings.map((h) => h.key), ['hl:spot:USDC', 'hl:staked']);
  // Fresh rows win over stale ones, and the stale mark goes.
  const r3 = carryForward(r.holdings, [{ key: 'hl:spot:USDC', usd: 1 }, { key: 'hl:staked', usd: 600 }], [], 2000, true);
  assert.ok(r3.holdings.every((h) => !h.stale));
  // A failure with nothing to fall back on, before any full read: the total is incomplete.
  assert.strictEqual(carryForward([], fresh, ['hl:vaults'], null, false).unknown, true);
});

test('the network allowlist refuses trading calls, unknown hosts and plain http', async () => {
  const net = require('../src/net');
  assert.strictEqual(net.check('https://api.schwabapi.com/trader/v1/accounts', 'GET'), '');
  assert.ok(net.check('https://api.schwabapi.com/trader/v1/accounts/ABC/orders', 'POST'), 'Schwab order placement is refused');
  assert.ok(net.check('https://api.schwabapi.com/trader/v1/accounts', 'POST'));
  assert.ok(net.check('https://api.hyperliquid.xyz/exchange', 'POST'), 'Hyperliquid trading endpoint is refused');
  assert.strictEqual(net.check('https://api.hyperliquid.xyz/info', 'POST'), '');
  assert.ok(net.check('https://production.plaid.com/transfer/create', 'POST'), 'Plaid transfers are refused');
  assert.ok(net.check('https://evil.example.com/x', 'GET'), 'unknown host');
  assert.ok(net.check('http://api.coingecko.com/api/v3/simple/price', 'GET'), 'plain http');
  assert.ok(net.check('https://api.coingecko.com.evil.com/api/v3/simple/price', 'GET'), 'look-alike host');
  assert.ok(net.check('https://api.mainnet-beta.solana.com/', 'POST', { method: 'sendTransaction' }), 'Solana send is refused');
  assert.strictEqual(net.check('https://api.mainnet-beta.solana.com/', 'POST', { method: 'getBalance' }), '');
  assert.ok(net.check('https://rpc.hyperliquid.xyz/evm', 'POST', { method: 'eth_sendRawTransaction' }));
  net.allowSolanaRpc('https://my-rpc.example.org/key');
  assert.strictEqual(net.check('https://my-rpc.example.org/key', 'POST', { method: 'getBalance' }), '');
  assert.ok(net.check('https://my-rpc.example.org/key', 'POST', { method: 'sendTransaction' }));
  assert.throws(() => net.allowSolanaRpc('http://my-rpc.example.org/'));
  net.allowSolanaRpc(null);
  await assert.rejects(() => net.req('https://evil.example.com/'), /Blocked/);
});

test('updates install only with the owner\u2019s signature over the right file and a newer version', () => {
  const nodeCrypto = require('crypto');
  const sig = require('../src/updatesig');
  const mk = () => { const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ed25519'); return { privateKey, spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }; };
  const owner = mk(), other = mk();
  const file = { name: 'All-My-Money-Setup-1.2.0.exe', size: 1000, sha512: 'abc==' };
  const text = sig.manifest({ version: '1.2.0', file: file.name, size: 1000, sha512: 'abc==' });
  const sign = (k, t) => nodeCrypto.sign(null, Buffer.from(t), k.privateKey).toString('base64');
  const base = { manifestText: text, sigB64: sign(owner, text), keys: [{ spki: owner.spki }], file, version: '1.2.0', current: '1.1.0' };
  assert.strictEqual(sig.verifyRelease(base), null, 'good signature');
  assert.ok(sig.verifyRelease({ ...base, keys: [] }), 'no key set up');
  assert.ok(sig.verifyRelease({ ...base, sigB64: sign(other, text) }), 'wrong key');
  assert.ok(sig.verifyRelease({ ...base, sigB64: '' }), 'missing signature');
  assert.ok(sig.verifyRelease({ ...base, manifestText: text.replace('1000', '1001') }), 'edited manifest');
  assert.ok(sig.verifyRelease({ ...base, file: { ...file, sha512: 'xyz==' } }), 'wrong file');
  assert.ok(sig.verifyRelease({ ...base, current: '1.2.0' }), 'not newer');
  assert.ok(sig.verifyRelease({ ...base, version: '1.3.0' }), 'manifest for another version');
  const old = sig.manifest({ version: '1.0.5', file: file.name, size: 1000, sha512: 'abc==' });
  assert.ok(sig.verifyRelease({ ...base, manifestText: old, sigB64: sign(owner, old), version: '1.0.5' }), 'an old signed release is refused');
  assert.strictEqual(sig.verifyRelease({ ...base, keys: [{ spki: other.spki }, { spki: owner.spki }] }), null, 'backup key list works');
  // electron-updater must still have the method the app replaces.
  const { NsisUpdater } = require('electron-updater/out/NsisUpdater');
  assert.strictEqual(typeof NsisUpdater.prototype.verifySignature, 'function');
  assert.match(fs.readFileSync(path.join(__dirname, '../src/updates.js'), 'utf8'), /updater\.verifySignature = \(file\) => checkSigned\(file\)/);
  assert.strictEqual(require('../package.json').dependencies['electron-updater'], '6.8.11', 'pinned exactly');
});

test('token names that look like ads are hidden', () => {
  const r = crypto.clean('Visit claim-usdc.com for rewards', 'hidden');
  assert.strictEqual(r, 'hidden');
  assert.strictEqual(crypto.clean('Hyperliquid', 'hidden'), 'Hyperliquid');
});

test('unified accounts are not double counted, and a gap with Hyperliquid\u2019s total is a warning, not money', async () => {
  reset();
  on((u, b) => b.type === 'userAbstraction', 'unifiedAccount');
  on((u, b) => b.type === 'spotClearinghouseState', { balances: [{ coin: 'USDC', token: 0, total: '35000' }] });
  on((u, b) => b.type === 'clearinghouseState', { marginSummary: { accountValue: '35250' }, assetPositions: [{ position: { coin: 'BTC', unrealizedPnl: '250' } }] });
  on((u, b) => b.type === 'spotMetaAndAssetCtxs', [{ tokens: [{ name: 'USDC', index: 0 }], universe: [] }, []]);
  on((u, b) => b.type === 'delegatorSummary', null);
  on((u, b) => b.type === 'userVaultEquities', []);
  on((u, b) => b.type === 'borrowLendUserState', { tokenToState: [] });
  on((u, b) => b.type === 'portfolio', [['day', { accountValueHistory: [[2, '36250']] }]]);
  on((u, b) => b.type === 'perpDexs', [null]);
  const h = await crypto.hyperliquid('0x' + '5'.repeat(40));
  const by = Object.fromEntries(h.map((x) => [x.key, x]));
  assert.strictEqual(by['hl:spot:USDC'].usd, 35000);
  assert.strictEqual(by['hl:perps'].usd, 250, 'only open profit, not the shared USDC again');
  assert.ok(!by['hl:other'], 'no money is added from Hyperliquid\u2019s total');
  assert.ok(h.warn.some((w) => /differs by \$1,000/.test(w)), 'the gap shows as a warning: ' + h.warn);
});

test('lent tokens count once', async () => {
  reset();
  on((u, b) => b.type === 'userAbstraction', 'default');
  on((u, b) => b.type === 'spotClearinghouseState', { balances: [] });
  on((u, b) => b.type === 'clearinghouseState', { marginSummary: { accountValue: '0' } });
  on((u, b) => b.type === 'spotMetaAndAssetCtxs', [{ tokens: [{ name: 'USDC', index: 0 }], universe: [] }, []]);
  on((u, b) => b.type === 'delegatorSummary', null);
  on((u, b) => b.type === 'userVaultEquities', []);
  on((u, b) => b.type === 'borrowLendUserState', { tokenToState: [[0, { supply: { basis: '24000', value: '25000' }, borrow: { basis: '0', value: '0' } }]] });
  on((u, b) => b.type === 'portfolio', [['day', { accountValueHistory: [[2, '25000']] }]]);
  on((u, b) => b.type === 'perpDexs', [null]);
  const h = await crypto.hyperliquid('0x' + '6'.repeat(40));
  assert.deepStrictEqual(h.map((x) => [x.key, x.usd]), [['hl:earn:USDC', 25000]]);
});

test('a Hyperliquid part that fails is named, not silently zero', async () => {
  reset();
  on((u, b) => b.type === 'spotClearinghouseState', { balances: [] });
  on((u, b) => b.type === 'spotMetaAndAssetCtxs', [{ tokens: [], universe: [] }, []]);
  on((u, b) => b.type === 'clearinghouseState', { marginSummary: { accountValue: '10' } });
  // staking and vault requests fall through to the 404 route
  const h = await crypto.hyperliquid('0x' + '7'.repeat(40));
  assert.ok(h.warn.includes('Hyperliquid staking') && h.warn.includes('Hyperliquid vaults'), String(h.warn));
  assert.ok(h.failed.includes('hl:staked') && h.failed.includes('hl:vaults'), 'failed parts are listed so the app keeps their last values');
});

/* ---------- Ethereum via Blockscout ---------- */
test('reads Ethereum-style tokens from Blockscout and drops spam', async () => {
  reset();
  const A = '0x' + '2'.repeat(40);
  on((u) => u === `https://eth.blockscout.com/api/v2/addresses/${A}`, { coin_balance: '1250000000000000000', exchange_rate: '3000' });
  on((u) => u === `https://eth.blockscout.com/api/v2/addresses/${A}/token-balances`, [
    { token: { address_hash: '0xusdc', symbol: 'USDC', name: 'USD Coin', decimals: '6', exchange_rate: '1', type: 'ERC-20', reputation: 'ok', volume_24h: '5000000000' }, value: '2400000000' },
    { token: { address_hash: '0xspam', symbol: 'WHITE', decimals: '18', exchange_rate: '0.00003295', type: 'ERC-20', reputation: 'ok', volume_24h: '342' }, value: '10000000000000000000000000000' },
    { token: { address_hash: '0xnoprice', symbol: 'FREE', decimals: '18', exchange_rate: null, type: 'ERC-20' }, value: '1000' },
    { token: { address_hash: '0xbad', symbol: 'SCAM', decimals: '18', exchange_rate: '1', type: 'ERC-20', reputation: 'scam' }, value: '1000000000000000000' },
    { token: { address_hash: '0xnft', symbol: 'NFT', type: 'ERC-721', exchange_rate: '5' }, value: '1' }
  ]);
  on((u) => u.includes('base.blockscout.com/api/v2/addresses/') && !u.endsWith('token-balances'), { coin_balance: '500000000000000000', exchange_rate: '3000' });
  on((u) => u.includes('base.blockscout.com') && u.endsWith('token-balances'), []);
  // Arbitrum, Optimism and Unichain return 404 (never used) through the default route.
  const r = await crypto.evmBlockscout(A);
  const syms = r.holdings.map((h) => h.chain + ':' + h.sym).sort();
  assert.deepStrictEqual(syms, ['Base:ETH', 'Ethereum:ETH', 'Ethereum:USDC']);
  const eth = r.holdings.find((h) => h.chain === 'Ethereum' && h.sym === 'ETH');
  assert.strictEqual(eth.qty, 1.25);
  assert.strictEqual(r.holdings.find((h) => h.sym === 'USDC').qty, 2400);
  assert.deepStrictEqual(r.warn, []);
});

test('reads Ethereum-style tokens from Alchemy with paging', async () => {
  reset();
  let n = 0;
  on((u) => u.includes('api.g.alchemy.com/data/v1/KEY/assets/tokens/by-address'), (u, b) => {
    n++;
    if (b.addresses[0].networks[0] === 'eth-mainnet' && !b.pageKey) return { data: { tokens: [{ network: 'eth-mainnet', tokenAddress: null, tokenBalance: '0x0de0b6b3a7640000', tokenMetadata: {}, tokenPrices: [{ currency: 'usd', value: '3000' }] }], pageKey: 'p2' } };
    if (b.pageKey === 'p2') return { data: { tokens: [{ network: 'base-mainnet', tokenAddress: '0xusdc', tokenBalance: '0x' + (5000000).toString(16), tokenMetadata: { symbol: 'USDC', decimals: 6, name: 'USD Coin' }, tokenPrices: [{ currency: 'usd', value: '1' }] }, { network: 'base-mainnet', tokenAddress: '0xspam', tokenBalance: '0x10', tokenMetadata: { symbol: 'SPAM', decimals: 0 }, tokenPrices: [] }] } };
    return { data: { tokens: [] }, error: { partialErrors: [{ network: 'hyperliquid-mainnet' }] } };
  });
  const r = await crypto.evmAlchemy('0x' + '3'.repeat(40), 'KEY');
  assert.strictEqual(r.holdings.length, 2);
  assert.strictEqual(r.holdings[0].qty, 1);
  assert.strictEqual(r.holdings[1].qty, 5);
  assert.ok(r.warn.includes('HyperEVM')); assert.ok(r.failed.includes('hyperliquid-mainnet:'), 'that network keeps its last values');
  assert.ok(n >= 3);
});

/* ---------- Solana ---------- */
test('reads Solana balance, tokens and staked SOL', async () => {
  reset();
  const A = 'DemoWa11etAddressForTests111111111111111';
  on((u, b) => u.includes('solana.com') && b.method === 'getBalance', { result: { value: 2500000000 } });
  on((u, b) => b && b.method === 'getTokenAccountsByOwner' && b.params[1].programId.startsWith('Tokenkeg'), { result: { value: [
    { account: { data: { parsed: { info: { mint: 'JUPmint', tokenAmount: { uiAmount: 2200, uiAmountString: '2200' } } } } } },
    { account: { data: { parsed: { info: { mint: 'SPAMmint', tokenAmount: { uiAmount: 1e9, uiAmountString: '1000000000' } } } } } },
    { account: { data: { parsed: { info: { mint: 'ZEROmint', tokenAmount: { uiAmount: 0, uiAmountString: '0' } } } } } }] } });
  on((u, b) => b && b.method === 'getTokenAccountsByOwner', { result: { value: [] } });
  on((u, b) => b && b.method === 'getProgramAccounts', { result: [{ account: { lamports: 10000000000 } }] });
  on((u) => u.startsWith('https://lite-api.jup.ag/tokens/v2/search?query='), [
    { id: 'So11111111111111111111111111111111111111112', symbol: 'SOL', name: 'Wrapped SOL', usdPrice: 140 },
    { id: 'JUPmint', symbol: 'JUP', name: 'Jupiter', usdPrice: 0.5, liquidity: 1e8 },
    { id: 'SPAMmint', symbol: 'SPAM', name: 'Spam', usdPrice: 0.01, liquidity: 50 }]);
  const r = await crypto.solana(A);
  const m = Object.fromEntries(r.holdings.map((h) => [h.key, h]));
  assert.strictEqual(m['sol:So11111111111111111111111111111111111111112'].qty, 2.5);
  assert.strictEqual(m['sol:So11111111111111111111111111111111111111112'].sym, 'SOL');
  assert.strictEqual(m['sol:JUPmint'].qty, 2200);
  assert.ok(!m['sol:SPAMmint'], 'spam dropped');
  assert.strictEqual(m['sol:staked'].qty, 10);
  assert.deepStrictEqual(r.warn, []);
});

/* ---------- Bitcoin and Zcash ---------- */
test('reads Bitcoin and Zcash balances', async () => {
  reset();
  on((u) => u.startsWith('https://mempool.space/api/address/'), { chain_stats: { funded_txo_sum: 150000000, spent_txo_sum: 50000000 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } });
  on((u) => u.startsWith('https://api.blockchair.com/zcash/dashboards/address/'), (u) => ({ data: { [u.split('/').pop()]: { address: { balance: 4800000000 } } } }));
  const b = await crypto.bitcoin('bc1qtestaddressqqqqqqqqqqqqqqqqqqqqqqqqqq');
  assert.strictEqual(b[0].qty, 1);
  assert.strictEqual(b[0].cg, 'bitcoin');
  const z = await crypto.zcash('t1DemoAddressForTests11111111111111');
  assert.strictEqual(z[0].qty, 48);
});

test('a wallet still reads when one of its sources is down', async () => {
  reset();
  on((u, b) => u.includes('hyperliquid.xyz/info') && b.type === 'spotClearinghouseState', { balances: [{ coin: 'HYPE', total: '5' }] });
  on((u, b) => u.includes('hyperliquid.xyz/info'), (u, b) => b.type === 'clearinghouseState' ? { marginSummary: { accountValue: '0' } } : b.type === 'spotMetaAndAssetCtxs' ? [{ tokens: [], universe: [] }, []] : null);
  on((u) => u.includes('rpc.hyperliquid.xyz/evm'), { result: '0x0' });
  // every Blockscout call fails with 500
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 500, body: {} });
  const r = await crypto.readWallet({ chain: 'evm', addr: '0x' + '4'.repeat(40) }, {});
  assert.strictEqual(r.holdings.length, 1);
  assert.ok(r.warn.includes('Ethereum'));
});

/* ---------- Schwab ---------- */
test('builds the Schwab sign-in link and reads the code', () => {
  const u = schwab.authUrl('KEY123', 'https://127.0.0.1:8182');
  assert.ok(u.startsWith('https://api.schwabapi.com/v1/oauth/authorize?'));
  assert.ok(u.includes('client_id=KEY123') && u.includes('redirect_uri=https%3A%2F%2F127.0.0.1%3A8182'));
  assert.strictEqual(schwab.codeFrom('https://127.0.0.1:8182/?code=C0.abc%40&session=xyz'), 'C0.abc@');
  assert.throws(() => schwab.codeFrom('https://127.0.0.1:8182/?error=access_denied'));
});

test('exchanges the Schwab code and refreshes tokens', async () => {
  reset();
  on((u, b) => u === 'https://api.schwabapi.com/v1/oauth/token' && String(b).includes('grant_type=authorization_code'), { access_token: 'A1', refresh_token: 'R1', expires_in: 1800 });
  on((u, b) => u === 'https://api.schwabapi.com/v1/oauth/token' && String(b).includes('grant_type=refresh_token'), { access_token: 'A2', refresh_token: 'R1', expires_in: 1800 });
  const keys = { appKey: 'K', appSecret: 'S', callback: 'https://127.0.0.1:8182' };
  const t = await schwab.exchangeCode(keys, 'C0.abc@', 1000);
  assert.strictEqual(t.access_token, 'A1');
  assert.strictEqual(t.refresh_expires_at, 1000 + schwab.WEEK);
  assert.strictEqual(calls[0].headers.Authorization, 'Basic ' + Buffer.from('K:S').toString('base64'));
  assert.ok(calls[0].body.includes('code=C0.abc%40'));
  // still fresh: no refresh call
  assert.strictEqual(await schwab.accessToken(keys, t, () => {}, 2000), 'A1');
  // expired access token: refresh
  let saved = null;
  assert.strictEqual(await schwab.accessToken(keys, t, (x) => { saved = x; }, 1000 + 3600e3), 'A2');
  assert.strictEqual(saved.refresh_token, 'R1');
  // refresh token past 7 days: sign in again
  await assert.rejects(schwab.accessToken(keys, t, () => {}, 1000 + schwab.WEEK + 1), (e) => e.needsLogin);
  // Schwab refuses the refresh: sign in again
  reset();
  on((u) => u.includes('/oauth/token'), { __status: 400, body: { error: 'invalid_grant' } });
  await assert.rejects(schwab.accessToken(keys, t, () => {}, 1000 + 3600e3), (e) => e.needsLogin);
});

test('maps Schwab accounts, positions and nicknames', async () => {
  reset();
  on((u) => u === 'https://api.schwabapi.com/trader/v1/accounts?fields=positions', [
    { securitiesAccount: { type: 'MARGIN', accountNumber: '12345498', positions: [{ longQuantity: 410, shortQuantity: 0, marketValue: 132512.1, instrument: { symbol: 'VTI', assetType: 'COLLECTIVE_INVESTMENT', description: 'VANGUARD TOTAL STOCK MKT ETF' } }], currentBalances: { liquidationValue: 146010.22, cashBalance: 13498.12 } }, aggregatedBalance: { liquidationValue: 146010.22 } },
    { securitiesAccount: { type: 'CASH', accountNumber: '00000042', positions: [], currentBalances: { liquidationValue: 1234.5, cashBalance: 0 } } }
  ]);
  on((u) => u === 'https://api.schwabapi.com/trader/v1/userPreference', { accounts: [{ accountNumber: '00000042', nickName: 'Test IRA' }] });
  const a = await schwab.fetchAccounts('TOKEN');
  assert.strictEqual(a.length, 2);
  assert.strictEqual(a[0].value, 146010.22);
  assert.strictEqual(a[0].holdings[0].sym, 'VTI');
  assert.strictEqual(a[0].holdings[1].sym, 'Cash');
  assert.strictEqual(a[0].guessCat, 'invest');
  assert.strictEqual(a[1].name, 'Test IRA');
  assert.strictEqual(a[1].guessCat, 'retire');
  assert.strictEqual(calls[0].headers.Authorization, 'Bearer TOKEN');
});

/* ---------- Plaid ---------- */
const PK = { clientId: 'cid', secret: 'sec', env: 'production' };
test('creates a Plaid hosted link and collects the result', async () => {
  reset();
  on((u, b) => u === 'https://production.plaid.com/link/token/create', (u, b) => { assert.deepStrictEqual(b.products, ['transactions']); assert.ok(b.hosted_link.completion_redirect_uri); assert.strictEqual(b.client_id, 'cid'); return { link_token: 'lt', hosted_link_url: 'https://secure.plaid.com/hl/abc' }; });
  let n = 0;
  on((u) => u.endsWith('/link/token/get'), () => (++n < 2 ? { link_sessions: [] } : { link_sessions: [{ finished_at: 'x', results: { item_add_results: [{ public_token: 'pub', institution: { name: 'Chase' } }] } }] }));
  on((u) => u.endsWith('/item/public_token/exchange'), { access_token: 'access-x', item_id: 'item-1' });
  const l = await plaid.createLink(PK, { kind: 'bank', userId: 'u' });
  assert.strictEqual(l.url, 'https://secure.plaid.com/hl/abc');
  const r = await plaid.linkResult(PK, l.linkToken, { sleep: async () => {} });
  assert.strictEqual(r.items[0].publicToken, 'pub');
  assert.strictEqual(r.items[0].institution.name, 'Chase');
  const ex = await plaid.exchange(PK, 'pub');
  assert.strictEqual(ex.accessToken, 'access-x');
});

test('notices a cancelled Plaid session', async () => {
  reset();
  on((u) => u.endsWith('/link/token/get'), { link_sessions: [{ finished_at: 'x', exit: { error: null } }] });
  const r = await plaid.linkResult(PK, 'lt', { sleep: async () => {} });
  assert.ok(r.cancelled);
});

test('maps Plaid bank, card and investment accounts', async () => {
  reset();
  on((u) => u.endsWith('/accounts/get'), { accounts: [
    { account_id: 'a1', name: 'Checking', mask: '4411', type: 'depository', subtype: 'checking', balances: { current: 1200.5 } },
    { account_id: 'a2', name: 'Card', mask: '1007', type: 'credit', subtype: 'credit card', balances: { current: 300 } },
    { account_id: 'a3', name: 'Roth', mask: '0001', type: 'investment', subtype: 'roth', balances: { current: null } }], item: { institution_id: 'ins_1' } });
  on((u) => u.endsWith('/investments/holdings/get'), { holdings: [{ account_id: 'a3', security_id: 's1', quantity: 10, institution_value: 5000 }], securities: [{ security_id: 's1', ticker_symbol: 'VOO', name: 'Vanguard S&P 500' }] });
  const r = await plaid.fetchAccounts(PK, 'access', 'invest');
  const by = Object.fromEntries(r.accounts.map((a) => [a.id, a]));
  assert.strictEqual(by['plaid:a1'].guessCat, 'cash');
  assert.strictEqual(by['plaid:a2'].guessCat, 'debt');
  assert.strictEqual(by['plaid:a3'].guessCat, 'retire');
  assert.strictEqual(by['plaid:a3'].value, 5000);
  assert.strictEqual(by['plaid:a3'].holdings[0].sym, 'VOO');
  assert.strictEqual(r.institutionId, 'ins_1');
});

test('flags a Plaid login that needs reconnecting', async () => {
  reset();
  on((u) => u.endsWith('/accounts/get'), { __status: 400, body: { error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'the login details of this item have changed', display_message: null } });
  await assert.rejects(plaid.fetchAccounts(PK, 'access', 'bank'), (e) => e.needsLogin && e.code === 'ITEM_LOGIN_REQUIRED');
});

test('estimates past bank balances from transactions', async () => {
  reset();
  on((u) => u.endsWith('/transactions/sync'), (u, b) => (!b.cursor
    ? { added: [{ account_id: 'a1', date: '2026-12-15', amount: 50 }, { account_id: 'a1', date: '2026-12-14', amount: -1000 }], has_more: true, next_cursor: 'c1', transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE' }
    : { added: [{ account_id: 'a1', date: '2026-12-16', amount: 20, pending: true }], has_more: false, next_cursor: 'c2' }));
  const tx = await plaid.transactionHistory(PK, 'access');
  assert.strictEqual(tx.length, 3);
  const h = Object.fromEntries(plaid.balanceHistory(1000, tx, '2026-12-17'));
  assert.strictEqual(h['2026-12-17'], 1000);
  assert.strictEqual(h['2026-12-16'], 1000); // pending ignored
  assert.strictEqual(h['2026-12-15'], 1000);
  assert.strictEqual(h['2026-12-14'], 1050); // before the $50 spend on the 15th
  assert.strictEqual(h['2026-12-13'], 50);   // before the $1,000 deposit on the 14th
});

test('waits while Plaid is still gathering history', async () => {
  reset();
  on((u) => u.endsWith('/transactions/sync'), { added: [], has_more: false, next_cursor: '', transactions_update_status: 'NOT_READY' });
  assert.strictEqual(await plaid.transactionHistory(PK, 'access'), null);
});

/* ---------- prices ---------- */
test('reads CoinGecko prices with an optional key', async () => {
  reset();
  on((u) => u.startsWith('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin%2Csolana'), { bitcoin: { usd: 96000, usd_24h_change: 1.5 }, solana: { usd: 140 } });
  const r = await prices.spot(['bitcoin', 'solana'], 'DEMO');
  assert.strictEqual(r.px.bitcoin, 96000);
  assert.strictEqual(r.ch.bitcoin, 1.5);
  assert.strictEqual(calls[0].headers['x-cg-demo-api-key'], 'DEMO');
});

/* ---------- totals ---------- */
test('adds up net worth, subtracting cards and leaving out excluded accounts', () => {
  const sources = [
    { id: 's', accounts: [{ cat: 'invest', value: 100 }, { cat: 'retire', value: 50 }, { cat: 'invest', value: 999, excluded: true }] },
    { id: 'b', accounts: [{ cat: 'cash', value: 20 }, { cat: 'debt', value: 5 }] },
    { id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: [{ kind: 'crypto', sym: 'ETH', qty: 2, cg: 'ethereum', usd: 1 }, { kind: 'crypto', sym: 'SPAM', qty: 1, usd: 1000 }, { kind: 'crypto', sym: 'HL-PERPS', qty: null, usd: 7 }] }] }
  ];
  const t = Calc.totals(sources, { ethereum: 10 }, ['SPAM']);
  assert.strictEqual(t.by.crypto, 27);
  assert.strictEqual(t.total, 100 + 50 + 20 - 5 + 27);
  assert.strictEqual(t.src.b, 15);
});

/* ---------- storage ---------- */
test('keeps keys encrypted and data readable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amm-'));
  const fake = { available: () => true, encrypt: (s) => Buffer.from(s.split('').reverse().join('')), decrypt: (b) => b.toString().split('').reverse().join('') };
  const st = createStore(dir, fake);
  st.setSecret('plaid.secret', 'abc123');
  assert.strictEqual(st.getSecret('plaid.secret'), 'abc123');
  assert.ok(!fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8').includes('abc123'));
  const d = st.load(); d.sources.push({ id: 'x' }); st.save(d);
  assert.strictEqual(st.load().sources[0].id, 'x');
  st.setSecret('plaid.secret', null);
  assert.strictEqual(st.getSecret('plaid.secret'), null);
  const off = createStore(dir, { ...fake, available: () => false });
  assert.throws(() => off.setSecret('k', 'v'));
});

test('the data file is encrypted, and an old plain one is moved in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amm-'));
  const fake = { available: () => true, encrypt: (s) => Buffer.from('ENC' + Buffer.from(s).toString('base64')), decrypt: (b) => Buffer.from(b.toString().slice(3), 'base64').toString() };
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ sources: [{ id: 'old', addr: 'SECRETADDR' }] }));
  const st = createStore(dir, fake);
  assert.strictEqual(st.load().sources[0].id, 'old', 'old plain data is read');
  assert.ok(!fs.existsSync(path.join(dir, 'data.json')), 'and the plain file is gone');
  assert.ok(!fs.readFileSync(path.join(dir, 'data.enc'), 'utf8').includes('SECRETADDR'));
  const d = st.load(); d.sources.push({ id: 'new' }); st.save(d);
  assert.deepStrictEqual(createStore(dir, fake).load().sources.map((x) => x.id), ['old', 'new']);
  // A file that can't be decrypted is kept aside, not overwritten.
  const bad = createStore(dir, { ...fake, decrypt: () => { throw new Error('no'); } });
  assert.deepStrictEqual(bad.load().sources, []);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('data.enc.broken-')));
});

test('only known contracts and mints are priced as the real coin, and a price far from the real coin is a copy', () => {
  const T = require('../src/tokens');
  assert.strictEqual(T.evmId('Arbitrum', '0x' + 'af88d065e77c8cc2239327c5edb3a432268e5831'.toUpperCase()), 'usd-coin', 'case does not matter');
  assert.strictEqual(T.evmId('Arbitrum', '0x' + '9'.repeat(40)), null, 'an unknown contract is not USDC, whatever its ticker');
  assert.strictEqual(T.evmId('Base', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'), null, 'a contract counts only on its own network');
  assert.strictEqual(T.solId('constructor'), null);
  for (const [chain, m] of Object.entries(T.EVM)) for (const a of Object.keys(m)) assert.ok(/^0x[0-9a-f]{40}$/.test(a), chain + ' ' + a);
  const fake = { kind: 'crypto', sym: 'USDT', qty: 1000, price: 1, usd: 1000, cg: null, key: 'Ethereum:0xfake' };
  assert.strictEqual(Calc.counts(fake, {}), false, 'a reader that found no known contract sets cg null');
  const copy = { kind: 'crypto', sym: 'UBTC', qty: 1, price: 30000, usd: 30000, cg: 'bitcoin', key: 'hl:spot:UBTC' };
  assert.strictEqual(Calc.counts(copy, { px: { bitcoin: 100000 } }), false, 'venue price 70% under the real coin');
  assert.ok(/copy/.test(Calc.pricing(copy, { px: { bitcoin: 100000 } }).reason));
  assert.strictEqual(Calc.counts({ ...copy, price: 99500 }, { px: { bitcoin: 100000 } }), true);
  assert.strictEqual(Calc.counts({ ...copy, price: 30000 }, { include: ['hl:spot:UBTC'], px: { bitcoin: 100000 } }), true, 'Pat can still count it by hand');
});

test('redirects are refused, except one hop from an update file on GitHub to GitHub\u2019s file host', async () => {
  const net = require('../src/net');
  const saved = net.http.fetch;
  const rel = 'https://github.com/patjaeg/all-my-money/releases/download/v1.2.0/All-My-Money-Setup-1.2.0.exe.manifest.json';
  const asset = 'https://release-assets.githubusercontent.com/github-production-release-asset/123/abc?sp=r&sig=x';
  const seen = [];
  const go = (to) => async (u, o) => { seen.push([u, o.headers]); return u === rel ? { status: 302, ok: false, headers: { get: () => to }, text: async () => '' } : { status: 200, ok: true, text: async () => '{"ok":1}' }; };
  try {
    net.http.fetch = go(asset);
    assert.deepStrictEqual(await net.req(rel), { ok: 1 }, 'GitHub release file host followed');
    assert.strictEqual(seen[1][0], asset);
    for (const bad of ['https://evil.example/x', 'http://release-assets.githubusercontent.com/github-production-release-asset/1', 'https://api.hyperliquid.xyz/exchange']) {
      net.http.fetch = go(bad);
      await assert.rejects(net.req(rel), /Blocked/, bad);
    }
    assert.ok(/redirect/.test(net.check(asset, 'GET')), 'the file host is never a first request');
    net.http.fetch = async () => ({ status: 307, ok: false, headers: { get: () => 'https://api.hyperliquid.xyz/info' }, text: async () => '' });
    await assert.rejects(net.req('https://api.hyperliquid.xyz/info', { method: 'POST', json: { type: 'meta' } }), /redirect of a POST/);
    net.http.fetch = async () => ({ status: 302, ok: false, headers: { get: () => asset }, text: async () => '' });
    await assert.rejects(net.req(rel), /too many redirects/, 'only one hop');
    // Any other host never follows a redirect, even to a host on the list: a Plaid secret must not be resent.
    net.http.fetch = async () => ({ status: 307, ok: false, headers: { get: () => 'https://production.plaid.com/accounts/get' }, text: async () => '' });
    await assert.rejects(net.req('https://api.coingecko.com/api/v3/simple/price'), /redirect from api\.coingecko\.com/);
    net.http.fetch = async () => ({ status: 302, ok: false, headers: { get: () => 'https://evil.example/' }, text: async () => '' });
    await assert.rejects(net.req('https://api.coingecko.com/api/v3/simple/price'), /Blocked/);
  } finally { net.http.fetch = saved; }
});

test('rows saved by an older version price by ticker only for native coins and Hyperliquid', () => {
  const old = (key, sym, cg) => ({ kind: 'crypto', sym, qty: 10, price: 1, usd: 10, cg, key });
  assert.strictEqual(Calc.counts(old('Arbitrum:0xfake', 'USDT', 'tether'), {}), false, 'an old token row with a ticker-based id');
  assert.strictEqual(Calc.counts(old('Arbitrum:native', 'ETH', 'ethereum'), {}), true);
  assert.strictEqual(Calc.counts(old('hl:spot:HYPE', 'HYPE', 'hyperliquid'), {}), true);
  assert.strictEqual(Calc.counts(old('sol:So11111111111111111111111111111111111111112', 'SOL', 'solana'), {}), true);
  assert.strictEqual(Calc.counts({ ...old('Arbitrum:0xaf88', 'USDC', 'usd-coin'), pv: 2 }, {}), true, 'a new row keeps its contract-based id');
});

test('the window page comes from app://bundle with the file-protocol fuse off', () => {
  const pkg = require('../package.json');
  assert.strictEqual(pkg.build.electronFuses.grantFileProtocolExtraPrivileges, false);
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.ok(!/loadFile\(/.test(main), 'no file:// page');
  assert.ok(!/'file:\/\//.test(main), 'no file:// sender check');
  const files = main.slice(main.indexOf('const APP_FILES = {'), main.indexOf('};', main.indexOf('const APP_FILES = {')));
  assert.deepStrictEqual((files.match(/^  '([^']+)':/gm) || []).map((l) => l.trim().slice(1, -2)).sort(), ['/calc.js', '/renderer/app.js', '/renderer/index.html', '/renderer/style.css']);
});

test('the signing script refuses a key the app does not trust and checks its own signature', () => {
  const nodeCrypto = require('crypto');
  const tool = require('../tools/sign-release.js');
  const appSig = require('../src/updatesig');
  const spki = (pub) => pub.export({ format: 'der', type: 'spki' }).toString('base64');
  const a = nodeCrypto.generateKeyPairSync('ed25519'), b = nodeCrypto.generateKeyPairSync('ed25519'), other = nodeCrypto.generateKeyPairSync('ed25519');
  const keys = [{ id: 'main', spki: spki(a.publicKey) }, { id: 'backup', spki: spki(b.publicKey) }];
  const f = { version: '1.2.0', file: 'All-My-Money-Setup-1.2.0.exe', size: 1000, sha512: 'abc==' };
  const text = tool.manifest(f);
  assert.strictEqual(text, appSig.manifest(f), 'same bytes as the app');
  const sign = (k) => nodeCrypto.sign(null, Buffer.from(text, 'utf8'), k).toString('base64');
  for (const k of [a.privateKey, b.privateKey]) {
    const sig = sign(k);
    assert.strictEqual(tool.checkSigned({ key: k, keys, text, sig, ...f }), null);
    assert.strictEqual(appSig.verifyRelease({ manifestText: text, sigB64: sig, keys, file: { name: f.file, size: f.size, sha512: f.sha512 }, version: '1.2.0', current: '1.1.0' }), null, 'the app accepts what the script lets through');
  }
  assert.match(tool.checkSigned({ key: other.privateKey, keys, text, sig: sign(other.privateKey), ...f }), /isn't one of the app's keys/);
  assert.match(tool.checkSigned({ key: a.privateKey, keys, text, sig: sign(b.privateKey).replace(/^./, (c) => (c === 'A' ? 'B' : 'A')), ...f }), /didn't verify/);
  assert.match(tool.checkSigned({ key: a.privateKey, keys, text, sig: sign(a.privateKey), ...f, size: 999 }), /doesn't match this installer/);
  assert.throws(() => tool.parseKeys('{"keys":[]}'), /holds no keys/);
  const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
  assert.throws(() => tool.parseKeys(JSON.stringify({ keys: [{ id: 'x', spki: spki(rsa.publicKey) }] })), /not an Ed25519/);
  assert.strictEqual(tool.parseKeys(JSON.stringify({ keys })).length, 2);
});

test('Hyperliquid prices are matched to their market by name, not position', () => {
  const meta = [{ tokens: [{ name: 'USDC', index: 0 }, { name: 'HYPE', index: 150 }, { name: 'MAX', index: 500 }],
    universe: [{ name: '@107', tokens: [150, 0], index: 107 }, { name: '@300', tokens: [500, 0], index: 300 }] },
    [{ coin: '@300', midPx: '0.004', dayNtlVlm: '1200' }, { coin: '@107', midPx: '31.5', dayNtlVlm: '9e7' }]];
  const px = crypto.hlSpotPrices(meta);
  assert.strictEqual(px.HYPE, 31.5);
  assert.strictEqual(px.MAX, 0.004);
});

test('Hyperliquid tokens count only when pinned by index and name; a look-alike counts $0', async () => {
  reset();
  const meta = [{ tokens: [{ name: 'USDC', index: 0 }, { name: 'HYPE', index: 150 }, { name: 'LINK', index: 901 }, { name: 'HYPE2', index: 902 }, { name: 'UBTC', index: 903, tokenId: '0x' + '12'.repeat(16) }],
    universe: [{ name: '@107', tokens: [150, 0] }, { name: '@901', tokens: [901, 0] }, { name: '@902', tokens: [902, 0] }] },
    [{ coin: '@107', midPx: '30', dayNtlVlm: '9e7' }, { coin: '@901', midPx: '20', dayNtlVlm: '5e6' }, { coin: '@902', midPx: '30', dayNtlVlm: '5e6' }]];
  on((u, b) => b.type === 'userAbstraction', null);
  on((u, b) => b.type === 'spotClearinghouseState', { balances: [
    { coin: 'USDC', token: 0, total: '100' }, { coin: 'HYPE', token: 150, total: '10' },
    // Anyone can deploy a token called LINK on Hyperliquid; its index isn't the pinned one.
    { coin: 'LINK', token: 901, total: '1000' },
    // A pinned name under another index is not the real coin either.
    { coin: 'HYPE', token: 902, total: '1000' },
    // Unit's coins are pinned by token ID: a UBTC with another ID is not bitcoin.
    { coin: 'UBTC', token: 903, total: '1' }] });
  on((u, b) => b.type === 'clearinghouseState', { marginSummary: { accountValue: '0' }, assetPositions: [] });
  on((u, b) => b.type === 'spotMetaAndAssetCtxs', meta);
  on((u, b) => b.type === 'delegatorSummary', { delegated: '5', undelegated: '0', totalPendingWithdrawal: '0' });
  on((u, b) => b.type === 'userVaultEquities', []);
  on((u, b) => b.type === 'borrowLendUserState', { tokenToState: [] });
  on((u, b) => b.type === 'portfolio', null);
  on((u, b) => b.type === 'perpDexs', [null]);
  const h = await crypto.hyperliquid('0x' + '7'.repeat(40));
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  const px = { hyperliquid: 30, chainlink: 20, bitcoin: 100000, 'usd-coin': 1 };
  const view = { hidden: [], include: [], px, liq: { hyperliquid: { vol: 2e8, mcap: 1e10 }, chainlink: { vol: 5e8, mcap: 1e10 } } };
  assert.strictEqual(Calc.totals(S, px, view).total, 100 + 10 * 30 + 5 * 30, 'USDC, HYPE spot and staked HYPE only');
  assert.deepStrictEqual(Calc.unpricedHoldings(S, px, view).map((u) => u.sym).sort(), ['HYPE', 'LINK', 'UBTC'], 'the fake LINK, the second HYPE and the unpinned UBTC count $0');
  // The look-alike check still runs on pinned tokens.
  const off = h.map((r) => (r.key === 'hl:spot:HYPE' && r.cg ? { ...r, price: 3 } : r));
  assert.ok(Calc.unpricedHoldings([{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: off }] }], px, view).some((u) => /copy/.test(u.reason)));
  // A Hyperliquid row saved by 1.1.0 (priced by ticker) counts $0 until it is read again.
  assert.strictEqual(Calc.counts({ kind: 'crypto', sym: 'LINK', qty: 1, cg: 'chainlink', pv: 2, key: 'hl:spot:LINK' }, view), false);
});

test('without a key, a network whose explorer fails is read from its public RPC node', async () => {
  reset();
  const A = '0x' + '5'.repeat(40);
  const USDC_ARB = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 503, body: {} });
  on((u) => u === 'https://arbitrum-one-rpc.publicnode.com', (u, b) => b.map((c) => ({ jsonrpc: '2.0', id: c.id,
    result: c.method === 'eth_getBalance' ? '0x' + (2n * 10n ** 18n).toString(16) : c.params[0].to === USDC_ARB ? '0x' + (12345678901n).toString(16) : '0x0' })));
  on((u) => u.includes('publicnode.com'), (u, b) => b.map((c) => ({ jsonrpc: '2.0', id: c.id, result: '0x0' })));
  const r = await crypto.evmNoKey(A);
  const by = Object.fromEntries(r.holdings.map((x) => [x.key, x]));
  assert.strictEqual(by['Arbitrum:native'].qty, 2);
  assert.strictEqual(by['Arbitrum:native'].cg, 'ethereum');
  assert.strictEqual(by['Arbitrum:' + USDC_ARB].qty, 12345.678901);
  assert.strictEqual(by['Arbitrum:' + USDC_ARB].cg, 'usd-coin');
  assert.deepStrictEqual(r.failed, ['Unichain:'], 'only the network with no RPC node here stays unread');
  const rpcCalls = calls.filter((c) => c.url.includes('publicnode.com'));
  assert.ok(rpcCalls.every((c) => c.body.every((x) => x.method === 'eth_getBalance' || (x.method === 'eth_call' && x.params[0].data.startsWith('0x70a08231')))));
});

test('the RPC nodes allow only coin and listed-token balances', () => {
  const { check } = require('../src/net');
  const U = 'https://ethereum-rpc.publicnode.com';
  const A = '0x' + '5'.repeat(40);
  const bal = (to, data) => ({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] });
  const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  assert.strictEqual(check(U, 'POST', [{ jsonrpc: '2.0', id: 0, method: 'eth_getBalance', params: [A, 'latest'] }, bal(USDC, '0x70a08231' + '0'.repeat(24) + '5'.repeat(40))]), '');
  assert.ok(check(U, 'POST', [bal('0x' + '9'.repeat(40), '0x70a08231' + '0'.repeat(24) + '5'.repeat(40))]), 'an unlisted contract');
  assert.ok(check(U, 'POST', [bal(USDC, '0xa9059cbb' + '0'.repeat(24) + '5'.repeat(40))]), 'any other function, such as transfer');
  assert.ok(check(U, 'POST', [{ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: ['0x00'] }]), 'sending a transaction');
  assert.ok(check(U, 'POST', [{ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: USDC, data: '0x70a08231' + '0'.repeat(24) + '5'.repeat(40), value: '0x1' }, 'latest'] }]), 'extra fields');
  assert.ok(check('https://evil-rpc.publicnode.com', 'POST', [{ jsonrpc: '2.0', id: 0, method: 'eth_getBalance', params: [A, 'latest'] }]), 'another node');
});

test('requests carry a plain app User-Agent, and a failed network says why', async () => {
  reset();
  const A = '0x' + '5'.repeat(40);
  on((u) => u.includes('blockscout') || u.includes('optimism.io'), { __status: 403, body: {} });
  on((u) => u.includes('publicnode.com'), { __status: 403, body: {} });
  on((u) => u.includes('rpc.hyperliquid.xyz'), { jsonrpc: '2.0', id: 1, result: '0x0' });
  on((u, b) => b && b.type === 'spotClearinghouseState', { balances: [{ coin: 'USDC', token: 0, total: '5' }] });
  on((u, b) => b && b.type === 'spotMetaAndAssetCtxs', [{ tokens: [{ name: 'USDC', index: 0 }], universe: [] }, []]);
  on((u) => u.includes('hyperliquid.xyz/info'), null);
  const r = await crypto.readWallet({ chain: 'evm', addr: A });
  assert.ok(calls.length && calls.every((c) => c.headers['User-Agent'] === 'AllMyMoney'), 'every request names the app, not a browser');
  const { setUserAgent } = require('../src/net');
  setUserAgent('1.1.1');
  reset(); on((u) => u.includes('mempool.space'), { chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } });
  await crypto.bitcoin('bc1qtestaddressqqqqqqqqqqqqqqqqqqqqqqqqqq');
  assert.strictEqual(calls[0].headers['User-Agent'], 'AllMyMoney/1.1.1');
  assert.ok(!/patjaeg|github|http|@|\(/i.test(calls[0].headers['User-Agent']), 'no owner, link or contact in the User-Agent');
  setUserAgent('not a version'); setUserAgent(undefined);
  assert.strictEqual(r.why.Ethereum, 'explorer HTTP 403, node HTTP 403');
  assert.strictEqual(r.why.Unichain, 'HTTP 403');
  assert.ok(!JSON.stringify(r.why).includes(A.slice(2, 12)), 'no address in the reasons');
});

test('reads Pendle PT, YT and LP positions as dollar rows, once each', async () => {
  reset();
  const A = '0x' + '6'.repeat(40);
  const M = '0x' + 'a'.repeat(40), M2 = '0x' + 'b'.repeat(40);
  on((u) => u === 'https://api-v2.pendle.finance/core/v1/dashboard/positions/database/' + A + '?filterUsd=0.1', { positions: [
    { chainId: 42161, openPositions: [{ marketId: '42161-' + M, pt: { balance: '12500', valuation: 3034.5 }, yt: { balance: '0', valuation: 0 }, lp: { balance: '0', valuation: 0 } }], closedPositions: [], syPositions: [], errorMessage: null },
    { chainId: 1, openPositions: [{ marketId: '1-' + M2, pt: { valuation: 0 }, yt: { valuation: 40.25 }, lp: { valuation: 310 } }], closedPositions: [{ marketId: '1-' + M2, pt: { valuation: 999 } }] }
  ] });
  on((u) => u.startsWith('https://api-v2.pendle.finance/core/v1/markets/all?isActive=true&ids='), { markets: [
    { id: '42161-' + M, name: 'sDEMO', expiry: '2027-06-24T00:00:00.000Z', details: { liquidity: 25000000 } },
    { id: '1-' + M2, name: 'weETH', expiry: '2027-06-24T00:00:00.000Z', details: { liquidity: 3000000 } }] });
  const h = await crypto.pendle(A);
  assert.deepStrictEqual(h.map((x) => [x.key, x.usd]), [['pendle:42161:' + M + ':pt', 3034.5], ['pendle:1:' + M2 + ':yt', 40.25], ['pendle:1:' + M2 + ':lp', 310]]);
  assert.ok(h.every((x) => x.usdRow && x.cg === null && x.chain === 'Pendle' && !x.notCounted));
  assert.strictEqual(h[0].name, 'Pendle PT sDEMO, expires Jun 24, 2027 (Arbitrum)');
  const ask = calls.find((c) => c.url.includes('/markets/all'));
  assert.ok(decodeURIComponent(ask.url).endsWith('ids=42161-' + M + ',1-' + M2), 'one details request for both markets');
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  assert.strictEqual(Calc.totals(S, {}, { hidden: [], include: [] }).total, 3034.5 + 40.25 + 310, 'closed positions are not counted');
});

test('a Pendle position counts $0 when its market is thin or not active, and can still be counted by hand', async () => {
  reset();
  const A = '0x' + '6'.repeat(40);
  const THIN = '0x' + 'c'.repeat(40), GONE = '0x' + 'd'.repeat(40);
  on((u) => u.includes('/dashboard/positions/database/'), { positions: [{ chainId: 42161, openPositions: [
    { marketId: '42161-' + THIN, pt: { valuation: 1000000 } }, { marketId: '42161-' + GONE, pt: { valuation: 5000 } }] }] });
  // Someone made a market with $5K of liquidity and sent the address a "$1M" position; the other market isn't active.
  on((u) => u.includes('/markets/all'), { markets: [{ id: '42161-' + THIN, name: 'FREE', expiry: '2027-01-01T00:00:00.000Z', details: { liquidity: 5000 } }] });
  const h = await crypto.pendle(A);
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  const v = { hidden: [], include: [] };
  assert.strictEqual(Calc.totals(S, {}, v).total, 0);
  const U = Calc.unpricedHoldings(S, {}, v);
  assert.match(U.find((u) => u.key.includes(THIN)).reason, /Thinly traded: about \$5,000 of liquidity/);
  assert.match(U.find((u) => u.key.includes(GONE)).reason, /doesn\u2019t list this market as active/);
  assert.strictEqual(Calc.totals(S, {}, { ...v, include: ['pendle:42161:' + GONE + ':pt'] }).total, 5000, 'Pat can count one by hand');
});

test('a matured Pendle PT that counted before keeps counting until redeemed; one that never counted stays $0', async () => {
  const A = '0x' + '6'.repeat(40), M = '0x' + 'e'.repeat(40), G = '0x' + 'f'.repeat(40);
  const positions = { positions: [{ chainId: 8453, openPositions: [{ marketId: '8453-' + M, pt: { valuation: 3100 } }, { marketId: '8453-' + G, pt: { valuation: 9000 } }] }] };
  const routes = () => {
    on((u) => u.includes('/dashboard/positions/database/'), positions);
    on((u) => u.includes('/markets/all?isActive=true'), { markets: [] });
    on((u) => u.includes('/markets/all?isActive=false'), { markets: [
      { id: '8453-' + M, name: 'sDEMO', expiry: '2026-01-01T00:00:00.000Z' },
      { id: '8453-' + G, name: 'FREE', expiry: '2026-01-01T00:00:00.000Z' }] });
  };
  // Last read: the first PT counted (active market); the second was never held.
  const prev = [{ kind: 'crypto', key: 'pendle:8453:' + M + ':pt', usdRow: true, usd: 3050 }];
  reset(); routes();
  const h = await crypto.pendle(A, prev);
  const mine = h.find((x) => x.key.includes(M)), gift = h.find((x) => x.key.includes(G));
  assert.ok(mine.matured && !mine.notCounted && /matured Jan 1, 2026, ready to redeem/.test(mine.name));
  assert.ok(gift.notCounted, 'a matured PT that never counted stays at $0');
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  assert.strictEqual(Calc.totals(S, {}, { hidden: [], include: [] }).total, 3100);
  // The next read still counts it (it is marked matured now).
  reset(); routes();
  const h2 = await crypto.pendle(A, h);
  assert.ok(h2.find((x) => x.key.includes(M)).matured);
  // A market that stopped being active before its expiry is not matured: $0 with the reason.
  reset();
  on((u) => u.includes('/dashboard/positions/database/'), positions);
  on((u) => u.includes('/markets/all?isActive=true'), { markets: [] });
  on((u) => u.includes('/markets/all?isActive=false'), { markets: [{ id: '8453-' + M, name: 'sDEMO', expiry: '2099-01-01T00:00:00.000Z' }] });
  const h3 = await crypto.pendle(A, prev);
  assert.ok(h3.find((x) => x.key.includes(M)).notCounted);
  // Only the market that counted before is looked up among inactive markets.
  const ask = calls.find((c) => c.url.includes('isActive=false'));
  assert.ok(decodeURIComponent(ask.url).endsWith('ids=8453-' + M));
});

test('an answer from Pendle that is not a positions list fails the read instead of reading as no positions', async () => {
  const A = '0x' + '6'.repeat(40);
  for (const body of [{}, { positions: null }, { positions: 'down for maintenance' }, '<html>maintenance</html>', [{ chainId: 1 }], { positions: [null] }]) {
    reset();
    on((u) => u.includes('/dashboard/positions/database/'), body);
    await assert.rejects(crypto.pendle(A), undefined, JSON.stringify(body));
  }
  // A network Pendle couldn't read fails the read too.
  reset();
  on((u) => u.includes('/dashboard/positions/database/'), { positions: [{ chainId: 42161, openPositions: [], errorMessage: 'timeout' }] });
  await assert.rejects(crypto.pendle(A));
  // So does a market list that isn't a list.
  reset();
  on((u) => u.includes('/dashboard/positions/database/'), { positions: [{ chainId: 1, openPositions: [{ marketId: '1-0x' + 'e'.repeat(40), pt: { valuation: 10 } }] }] });
  on((u) => u.includes('/markets/all'), { error: 'busy' });
  await assert.rejects(crypto.pendle(A));
  // A real empty account is fine, and makes no market request.
  reset();
  on((u) => u.includes('/dashboard/positions/database/'), { positions: [] });
  assert.deepStrictEqual(await crypto.pendle(A), []);
  assert.ok(!calls.some((c) => c.url.includes('/markets/all')));
});

test('the Pendle host allows only the positions list and the market list', () => {
  const { check } = require('../src/net');
  const A = '0x' + '6'.repeat(40);
  assert.strictEqual(check('https://api-v2.pendle.finance/core/v1/dashboard/positions/database/' + A + '?filterUsd=0.1', 'GET'), '');
  assert.ok(check('https://api-v2.pendle.finance/core/v1/sdk/42161/markets/' + A + '/swap', 'GET'), 'no trade routes');
  assert.strictEqual(check('https://api-v2.pendle.finance/core/v1/markets/all?isActive=true&ids=42161-' + A, 'GET'), '');
  assert.ok(check('https://api-v2.pendle.finance/core/v1/dashboard/positions/database/' + A, 'POST'), 'GET only');
});

test('the app clears the certificate-check override and never resends Schwab\u2019s sign-in code', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.ok(main.indexOf('delete process.env.NODE_TLS_REJECT_UNAUTHORIZED') > -1 && main.indexOf('delete process.env.NODE_TLS_REJECT_UNAUTHORIZED') < main.indexOf("require('./net')"), 'cleared before any request code loads');
  const once = main.match(/\n    if \((\/\^https:.*\$\/)\.test\(String\(u\)\)\) return globalThis\.fetch\(u, o\);/);
  assert.ok(once, 'one-time calls go through Node only');
  const re = eval(once[1]);
  for (const u of ['https://api.schwabapi.com/v1/oauth/token', 'https://production.plaid.com/item/public_token/exchange', 'https://production.plaid.com/item/remove']) assert.ok(re.test(u), u + ' is never resent');
  assert.ok(!re.test('https://api.coingecko.com/api/v3/simple/price'));
});

test('the window shows the app version and update state at the bottom of the side menu', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  const side = html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  assert.ok(/<footer id="foot"[^>]*>/.test(side), 'version inside the side menu, which never scrolls');
  assert.ok(/function render\(\) \{\n  if \(!S\) return;\n  alerts\(\);\n  footer\(\);/.test(js), 'drawn on every render');
  assert.ok(js.includes("'All My Money ' + esc(S.version || '')"), 'version is escaped');
  assert.ok(js.includes('data-act="update-install"') && js.includes('Restart to update'), 'a ready update can be installed');
});

test('Settings opens from a cog at the top right of every page, not from the page itself', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const head = html.slice(html.indexOf('<header class="pagehead">'), html.indexOf('</header>'));
  assert.ok(/<button class="iconbtn cog" id="cogBtn" aria-label="Settings"/.test(head) && head.lastIndexOf('<button') === head.indexOf('id="cogBtn"') - '<button class="iconbtn cog" '.length, 'the cog is the last button in the page header');
  assert.ok(html.includes('id="setdlg"') && html.includes('role="tablist"'), 'a Settings sheet with tabs');
  assert.ok(!html.includes('id="v-settings"') && !html.includes('How this stays current</h2>'), 'no settings section in the page');
});

test('redraws keep open lists open: the renderer only rewrites a part when its HTML changed', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  assert.ok(js.includes("const put = (el, html) => { if (el && drawn.get(el) !== html)"), 'write only on change');
  assert.ok(!/\$\('#unpriced'\)\.innerHTML\s*=/.test(js) && !/<details/.test(js), 'the not-counted list is not a details element rebuilt closed');
  assert.ok(/open\.has\('unp'\)/.test(js), 'its open state comes from memory');
});

test('the theme setting takes only system, light or dark', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.ok(main.includes("if (!['system', 'light', 'dark'].includes(value)) return { ok: false };"));
  assert.ok(/minWidth: 1100, minHeight: 720/.test(main));
});

test('reads Lighter trading accounts and pool shares by address, and skips a pool the address runs', async () => {
  reset();
  const A = '0x' + '7'.repeat(40);
  on((u) => u === 'https://mainnet.zklighter.elliot.ai/api/v1/account?by=l1_address&value=' + A, { code: 200, accounts: [
    { account_index: 501, total_asset_value: '1850.25', collateral: '1900', positions: [], shares: [{ public_pool_index: 281, shares_amount: 2500, entry_usdc: '800' }] },
    { account_index: 502, total_asset_value: '0', collateral: '0', shares: [] },
    { account_index: 900, total_asset_value: '50000', pool_info: { total_shares: 100000 }, shares: [] }] });
  on((u) => u === 'https://mainnet.zklighter.elliot.ai/api/v1/account?by=index&value=281', { accounts: [{ account_index: 281, name: 'LLP', total_asset_value: '400000', pool_info: { total_shares: 1000000 } }] });
  const h = await crypto.lighter(A);
  assert.deepStrictEqual(h.map((x) => [x.key, x.usd]), [['lighter:acct:501', 1850.25], ['lighter:pool:281', 1000]]);
  assert.ok(h.every((x) => x.usdRow && x.cg === null && x.chain === 'Lighter'));
  assert.match(h[1].name, /^Lighter LLP \(0\.25% of the pool\)$/);
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  assert.strictEqual(Calc.totals(S, {}, { hidden: [], include: [] }).total, 2850.25, 'the pool the address runs is not counted');
});

test('Lighter: an address that never used it is no rows, and an odd answer fails the read', async () => {
  const A = '0x' + '7'.repeat(40);
  reset();
  on((u) => u.includes('by=l1_address'), { __status: 400, body: { code: 21100, message: 'account not found' } });
  assert.deepStrictEqual(await crypto.lighter(A), []);
  for (const body of [{}, { accounts: null }, '<html>down</html>', { accounts: [null] }, { accounts: [{ account_index: 'x', total_asset_value: '5' }] }, { accounts: [{ account_index: 1, total_asset_value: 'lots' }] }]) {
    reset();
    on((u) => u.includes('by=l1_address'), body);
    await assert.rejects(crypto.lighter(A), undefined, JSON.stringify(body));
  }
  reset();
  on((u) => u.includes('by=l1_address'), { accounts: [{ account_index: 1, total_asset_value: '5', shares: [{ public_pool_index: 9, shares_amount: 10 }] }] });
  on((u) => u.includes('by=index'), { accounts: [{ account_index: 9, total_asset_value: '100', pool_info: { total_shares: 0 } }] });
  await assert.rejects(crypto.lighter(A), undefined, 'a pool with no shares');
  reset();
  on((u) => u.includes('by=l1_address'), { __status: 500, body: { message: 'not found' } });
  await assert.rejects(crypto.lighter(A), undefined, 'a server error is not "never used"');
});

test('reads Polymarket positions from the proxy wallet, open and ready to cash in', async () => {
  reset();
  const A = '0x' + '8'.repeat(40), P = '0x' + '9'.repeat(40);
  on((u) => u === 'https://gamma-api.polymarket.com/public-profile?address=' + A, { proxyWallet: '0x' + '9'.repeat(40), name: 'x' });
  on((u) => u === 'https://data-api.polymarket.com/v2/positions?user=' + P + '&status=OPEN&limit=500', { data: [
    { asset: '111', condition_id: '0xabc', title: 'Will the home team win the final?', outcome: 'Yes', current_size: 1000, current_price: 0.62, current_value: 620 },
    { asset: '112', condition_id: '0xdef', title: 'Some market', outcome: 'No', current_size: 10, current_price: 0, current_value: 0 }], pagination: { next_cursor: 'c2' } });
  on((u) => u === 'https://data-api.polymarket.com/v2/positions?user=' + P + '&status=OPEN&limit=500&cursor=c2', { data: [
    { asset: '113', title: 'Visit www.claim-prize.example to claim', outcome: 'Yes', current_size: 100, current_price: 0.5, current_value: 50 }], pagination: { next_cursor: null } });
  on((u) => u.includes('status=REDEEMABLE'), { data: [{ asset: '114', title: 'Resolved one', outcome: 'Yes', current_size: 640, current_price: 1, current_value: 640 }], pagination: { next_cursor: null } });
  // Cash in the proxy wallet: 250 USDC.e on Polygon.
  const USDCE = '0x2791bca1f2de4661ed88a30c99a7a9449aa84174';
  on((u) => u === 'https://polygon-bor-rpc.publicnode.com', (u, b) => b.map((c) => ({ jsonrpc: '2.0', id: c.id, result: c.method === 'eth_call' && c.params[0].to === USDCE && c.params[0].data.endsWith(P.slice(2)) ? '0x' + (250n * 10n ** 6n).toString(16) : '0x0' })));
  const h = await crypto.polymarket(A);
  assert.deepStrictEqual(h.filter((x) => x.usdRow).map((x) => [x.key, x.usd]), [['poly:111', 620], ['poly:113', 50], ['poly:114', 640]]);
  const cash = h.filter((x) => !x.usdRow);
  assert.deepStrictEqual(cash.map((x) => [x.key, x.qty, x.cg, x.chain]), [['poly:cash:' + USDCE, 250, 'usd-coin', 'Polymarket']]);
  assert.strictEqual(h.proxy, P, 'the proxy is handed back to be kept');
  const S2 = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  assert.strictEqual(Calc.totals(S2, { 'usd-coin': 1 }, { hidden: [], include: [] }).total, 1560, 'positions plus cash');
  assert.strictEqual(h.filter((x) => x.usdRow)[1].name, 'Polymarket: a market (Yes)', 'a lure in a title is not shown');
  assert.match(h.filter((x) => x.usdRow)[2].name, /resolved, ready to cash in$/);
  assert.ok(h.every((x) => x.chain === 'Polymarket'));
});

test('Polymarket: shares that were sent to the wallet and never bought count $0 until counted by hand', async () => {
  reset();
  const A = '0x' + '8'.repeat(40);
  on((u) => u.includes('/public-profile'), { __status: 404, body: {} });
  on((u) => u.includes('status=OPEN'), { data: [
    { asset: '1', title: 'Bought', current_size: 100, current_price: 0.5, current_value: 50, entry_cost_usdc: 40, total_size: 100 },
    { asset: '2', title: 'Sent', current_size: 10000, current_price: 0.9, current_value: 9000, entry_cost_usdc: 0, total_size: 0 },
    { asset: '3', title: 'Older answer', current_size: 10, current_price: 0.5, current_value: 5 },
    // The same two cases with the older field names.
    { asset: '4', title: 'Bought', size: 20, curPrice: 0.5, currentValue: 10, initialValue: 8, totalBought: 20 },
    { asset: '5', title: 'Sent', size: 1000, curPrice: 0.5, currentValue: 500, initialValue: 0, totalBought: 0 },
    { asset: '6', title: 'Sent', size: 100, curPrice: 0.5, currentValue: 50, grossInitialValue: 0, totalBought: 0 }] });
  on((u) => u.includes('status=REDEEMABLE'), { data: [] });
  const h = await crypto.polymarket(A);
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  assert.strictEqual(Calc.totals(S, {}, { hidden: [], include: [] }).total, 65, 'bought ones count, with either spelling');
  const U = Calc.unpricedHoldings(S, {}, { hidden: [], include: [] });
  assert.deepStrictEqual(U.map((u) => u.key), ['poly:2', 'poly:5', 'poly:6'], 'sent ones are caught with either spelling');
  assert.ok(U.every((u) => /never bought/.test(u.reason)));
  assert.strictEqual(Calc.totals(S, {}, { hidden: [], include: ['poly:2'] }).total, 9065, 'can be counted by hand');
});

test('Polymarket: a position the open and the ready-to-cash-in lists both return counts once', async () => {
  reset();
  const A = '0x' + '8'.repeat(40);
  // As Polymarket answered on Dec 22, 2026: both status lists held the same two positions.
  const both = { data: [
    { token_id: '901', condition_id: '0xa1', title: 'One', outcome: 'Yes', current_size: 1000, current_price: 0.6, current_value: 600, redeemable: false, entry_cost_usdc: 500, total_size: 1000 },
    { token_id: '902', condition_id: '0xa2', title: 'Two', outcome: 'No', current_size: 700, current_price: 1, current_value: 700, redeemable: true, entry_cost_usdc: 300, total_size: 700 }], pagination: { next_cursor: null } };
  on((u) => u.includes('/public-profile'), { __status: 404, body: {} });
  on((u) => u.includes('/v2/positions'), both);
  const h = await crypto.polymarket(A);
  assert.deepStrictEqual(h.map((x) => [x.key, x.usd]), [['poly:901', 600], ['poly:902', 700]]);
  const S = [{ id: 'w', accounts: [{ cat: 'crypto', fromHoldings: true, holdings: h }] }];
  assert.strictEqual(Calc.totals(S, {}, { hidden: [], include: [] }).total, 1300, 'not 2600');
  assert.ok(!/ready to cash in/.test(h[0].name) && /ready to cash in/.test(h[1].name), 'from each position\u2019s own redeemable field');
});

test('Hyperliquid USDT0 and USDH are pinned by their live index and token ID', () => {
  const { hlId } = require('../src/tokens');
  assert.strictEqual(hlId(268, 'USDT0', '0x25faedc3f054130dbb4e4203aca63567'), 'tether');
  assert.strictEqual(hlId(360, 'USDH', '0x54e00a5988577cb0b0c9ab0cb6ef7f4b'), 'usd-coin');
  assert.strictEqual(hlId(999, 'USDT0', '0x' + 'ab'.repeat(16)), null, 'a look-alike USDT0 is not pinned');
});

test('Polymarket: a proxy found once is used again without the profile lookup', async () => {
  reset();
  const A = '0x' + '8'.repeat(40), P = '0x' + '9'.repeat(40);
  on((u) => u.includes('/public-profile'), { __status: 500, body: {} });
  on((u) => u.includes('polygon-bor-rpc'), (u, b) => b.map((c) => ({ jsonrpc: '2.0', id: c.id, result: '0x0' })));
  on((u) => u.includes('/v2/positions?user=' + P + '&status=OPEN'), { data: [{ asset: '7', title: 't', current_size: 10, current_price: 0.5, current_value: 5 }] });
  on((u) => u.includes('/v2/positions?user=' + P + '&status=REDEEMABLE'), { data: [] });
  const h = await crypto.polymarket(A, P);
  assert.deepStrictEqual(h.map((x) => x.usd), [5]);
  assert.ok(!calls.some((c) => c.url.includes('/public-profile')), 'no lookup when the proxy is known');
});

test('Polymarket: no profile asks the address itself, and a position that does not add up fails the read', async () => {
  const A = '0x' + '8'.repeat(40);
  reset();
  on((u) => u.includes('/public-profile'), { __status: 404, body: { error: 'profile not found' } });
  on((u) => u.includes('/v2/positions?user=' + A), { data: [], pagination: { next_cursor: null } });
  const none = await crypto.polymarket(A);
  assert.deepStrictEqual([...none], []);
  assert.strictEqual(none.proxy, undefined, 'nothing is kept when there is no profile');
  assert.ok(calls.some((c) => c.url.includes('user=' + A + '&status=OPEN')));
  assert.ok(!calls.some((c) => c.url.includes('polygon')), 'the address\u2019s own Polygon balance is read with the wallet, not here');
  for (const bad of [{ current_size: 100, current_price: 0.5, current_value: 5000 }, { current_size: 100, current_price: 3, current_value: 300 }, { current_size: 'x', current_price: 0.5, current_value: 1 }, null]) {
    reset();
    on((u) => u.includes('/public-profile'), { proxyWallet: A });
    on((u) => u.includes('/v2/positions'), { data: [bad && { asset: '1', title: 't', ...bad }] });
    await assert.rejects(crypto.polymarket(A), undefined, JSON.stringify(bad));
  }
  for (const body of [{}, '<html>down</html>', { data: 'oops' }]) {
    reset();
    on((u) => u.includes('/public-profile'), { proxyWallet: A });
    on((u) => u.includes('/v2/positions'), body);
    await assert.rejects(crypto.polymarket(A), undefined, JSON.stringify(body));
  }
  reset();
  on((u) => u.includes('/public-profile'), { proxyWallet: 'not-an-address' });
  await assert.rejects(crypto.polymarket(A));
});

test('the allowlist lets Lighter and Polymarket read and nothing else', () => {
  const { check } = require('../src/net');
  assert.strictEqual(check('https://mainnet.zklighter.elliot.ai/api/v1/account?by=index&value=1', 'GET'), '');
  assert.notStrictEqual(check('https://mainnet.zklighter.elliot.ai/api/v1/sendTx', 'POST'), '');
  assert.notStrictEqual(check('https://mainnet.zklighter.elliot.ai/api/v1/account', 'POST'), '');
  assert.strictEqual(check('https://gamma-api.polymarket.com/public-profile?address=0x' + '1'.repeat(40), 'GET'), '');
  assert.strictEqual(check('https://data-api.polymarket.com/v2/positions?user=0x' + '1'.repeat(40), 'GET'), '');
  assert.notStrictEqual(check('https://clob.polymarket.com/order', 'POST'), '');
  assert.notStrictEqual(check('https://data-api.polymarket.com/trades', 'GET'), '');
});

test('update-keys.json holds only Ed25519 public keys', () => {
  const nodeCrypto = require('crypto');
  const { keys } = require('../src/update-keys.json');
  assert.ok(Array.isArray(keys) && keys.length <= 3);
  for (const k of keys) {
    assert.deepStrictEqual(Object.keys(k).sort(), ['id', 'spki'], 'only an id and a public key, nothing else');
    const key = nodeCrypto.createPublicKey({ key: Buffer.from(k.spki, 'base64'), format: 'der', type: 'spki' });
    assert.strictEqual(key.asymmetricKeyType, 'ed25519');
    assert.strictEqual(key.type, 'public');
  }
});

(async () => {
  let fail = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).split('\n').slice(0, 4).join('\n     ')); }
  }
  console.log(`\n${tests.length - fail}/${tests.length} passed`);
  process.exit(fail ? 1 : 0);
})();
