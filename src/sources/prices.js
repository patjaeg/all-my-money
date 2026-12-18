// Live coin prices and price history from CoinGecko's public API. An optional free "demo" key raises the rate limit.
const { req } = require('../net');

function base(key) {
  return { root: 'https://api.coingecko.com/api/v3', headers: key ? { 'x-cg-demo-api-key': key } : {} };
}

async function spot(ids, key) {
  if (!ids.length) return {};
  const b = base(key);
  const r = await req(`${b.root}/simple/price?ids=${encodeURIComponent(ids.join(','))}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true&include_market_cap=true`, { headers: b.headers });
  const px = {}, ch = {}, liq = {};
  for (const [id, v] of Object.entries(r || {})) {
    if (v && v.usd != null && Number.isFinite(Number(v.usd))) px[id] = Number(v.usd);
    if (v && v.usd_24h_change != null) ch[id] = Number(v.usd_24h_change);
    // Trading volume and market value decide whether a coin's price is reliable enough to count (Calc.pricing).
    if (v && v.usd_24h_vol != null && v.usd_market_cap != null) liq[id] = { vol: Number(v.usd_24h_vol), mcap: Number(v.usd_market_cap) };
  }
  return { px, ch, liq };
}

// Daily prices for the past year: [[ms, price], ...]
async function history(id, key) {
  const b = base(key);
  const r = await req(`${b.root}/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=365&interval=daily`, { headers: b.headers });
  return ((r && r.prices) || []).map((p) => [Number(p[0]), Number(p[1])]);
}

module.exports = { spot, history };
