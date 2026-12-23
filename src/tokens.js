// Token contracts that are priced as the real coin. A token is valued at CoinGecko's price only when it is a
// network's own coin or its contract is on this list. Any other token, even one using a known ticker like USDT,
// counts as $0 and shows in the "not counted" list, because anyone can make a token with any ticker.
// A wrong or missing entry only makes a real token show as $0 (Pat can still count it by hand); it can never
// make a fake one count. Addresses are public token contracts, stored lower case.
const EVM = {
  // network name used by the readers -> { contract: CoinGecko id }
  Ethereum: {
    '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'usd-coin',
    '0xdac17f958d2ee523a2206206994597c13d831ec7': 'tether',
    '0x6b175474e89094c44da98b954eedeac495271d0f': 'dai',
    '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': 'ethereum', // WETH
    '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': 'bitcoin', // WBTC
    '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': 'wrapped-steth',
    '0xae7ab96520de3a18e5e111b5eaab095312d7fe84': 'staked-ether',
    '0x4c9edd5852cd905f086c759e8383e09bff1e68b3': 'ethena-usde',
    '0x808507121b80c02388fad14726482e061b8da827': 'pendle'
  },
  Arbitrum: {
    '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 'usd-coin',
    '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 'tether',
    '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': 'ethereum', // WETH
    '0x912ce59144191c1204e64559fe8253a0e49e6548': 'arbitrum',
    '0x0c880f6761f1af8d9aa9c466984b80dab9a8c9e8': 'pendle'
  },
  Base: {
    '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 'usd-coin',
    '0x4200000000000000000000000000000000000006': 'ethereum' // WETH
  },
  Optimism: {
    '0x0b2c639c533813f4aa9d7837caf62653d097ff85': 'usd-coin',
    '0x4200000000000000000000000000000000000006': 'ethereum', // WETH
    '0x4200000000000000000000000000000000000042': 'optimism'
  },
  // USDC, and USDC.e (bridged; the cash Polymarket holds)
  Polygon: { '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 'usd-coin', '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': 'usd-coin' },
  Avalanche: { '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 'usd-coin' },
  'BNB Chain': {
    '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'usd-coin',
    '0x55d398326f99059ff775485246999027b3197955': 'tether'
  }
};
// Decimals of each listed contract, for reading balances straight from a network's public RPC node.
// Most stablecoins use 6, but on BNB Chain USDC and USDT use 18. An entry with no decimals here is not read by RPC.
const DECIMALS = {
  Ethereum: { '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 6, '0xdac17f958d2ee523a2206206994597c13d831ec7': 6, '0x6b175474e89094c44da98b954eedeac495271d0f': 18, '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': 18, '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': 8, '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': 18, '0xae7ab96520de3a18e5e111b5eaab095312d7fe84': 18, '0x4c9edd5852cd905f086c759e8383e09bff1e68b3': 18, '0x808507121b80c02388fad14726482e061b8da827': 18 },
  Arbitrum: { '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 6, '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 6, '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': 18, '0x912ce59144191c1204e64559fe8253a0e49e6548': 18, '0x0c880f6761f1af8d9aa9c466984b80dab9a8c9e8': 18 },
  Base: { '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 6, '0x4200000000000000000000000000000000000006': 18 },
  Optimism: { '0x0b2c639c533813f4aa9d7837caf62653d097ff85': 6, '0x4200000000000000000000000000000000000006': 18, '0x4200000000000000000000000000000000000042': 18 },
  Polygon: { '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 6, '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': 6 },
  Avalanche: { '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 6 },
  'BNB Chain': { '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 18, '0x55d398326f99059ff775485246999027b3197955': 18 }
};
// Display tickers for the listed contracts (the RPC read has no token names).
const SYMBOL = { 'usd-coin': 'USDC', tether: 'USDT', dai: 'DAI', ethereum: 'WETH', bitcoin: 'WBTC', 'wrapped-steth': 'wstETH', 'staked-ether': 'stETH', 'ethena-usde': 'USDe', pendle: 'PENDLE', arbitrum: 'ARB', optimism: 'OP' };

// Hyperliquid spot tokens that count, each pinned by name plus Hyperliquid's token index or its 128-bit token ID.
// Anyone can deploy a Hyperliquid token called "LINK"; it would have another index and ID, so it counts $0.
// USDC and HYPE: Hyperliquid's own tokens, indexes 0 and 150. Unit's bridged coins: token IDs from Unit's own
// token-metadata page (docs.hyperunit.xyz). All checked against Hyperliquid's live spotMeta on Dec 20, 2026.
const HL = [
  { name: 'USDC', index: 0, tokenId: '0x6d1e7cde53ba9467b783cb7c530ce054', cg: 'usd-coin' },
  { name: 'HYPE', index: 150, tokenId: '0x0d01dc56dcaaca66ad901c959b4011ec', cg: 'hyperliquid' },
  { name: 'UBTC', tokenId: '0x8f254b963e8468305d409b33aa137c67', cg: 'bitcoin' },
  { name: 'UETH', tokenId: '0xe1edd30daaf5caac3fe63569e24748da', cg: 'ethereum' },
  { name: 'USOL', tokenId: '0x49b67c39f5566535de22b29b0e51e685', cg: 'solana' },
  { name: 'UZEC', tokenId: '0x1c994ad3381d31c86c8c2d74ed89a365', cg: 'zcash' },
  // Stablecoins, pinned by index and token ID as Hyperliquid's live spotMeta listed them on Dec 22, 2026.
  { name: 'USDT0', index: 268, tokenId: '0x25faedc3f054130dbb4e4203aca63567', cg: 'tether' },
  { name: 'USDH', index: 360, tokenId: '0x54e00a5988577cb0b0c9ab0cb6ef7f4b', cg: 'usd-coin' }
];

// Solana token mints -> CoinGecko id.
const SOLANA = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'usd-coin',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'tether',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'jupiter-exchange-solana',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'msol',
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 'jito-staked-sol'
};
// Each network's own coin.
const NATIVE = { ETH: 'ethereum', POL: 'polygon-ecosystem-token', BNB: 'binancecoin', AVAX: 'avalanche-2', HYPE: 'hyperliquid', SOL: 'solana', BTC: 'bitcoin', ZEC: 'zcash' };

const evmId = (chain, contract) => ((EVM[chain] || {})[String(contract || '').toLowerCase()]) || null;
const solId = (mint) => (Object.prototype.hasOwnProperty.call(SOLANA, mint) ? SOLANA[mint] : null);
const nativeId = (sym) => NATIVE[String(sym || '').toUpperCase()] || null;
// The CoinGecko id for a Hyperliquid spot token, or null. Name and (index or token ID) must both match.
const hlId = (index, name, tokenId) => {
  const id = String(tokenId || '').toLowerCase();
  const e = HL.find((x) => x.name === name && ((x.index != null && x.index === index) || (x.tokenId && x.tokenId === id)));
  return e ? e.cg : null;
};

module.exports = { EVM, DECIMALS, SYMBOL, HL, SOLANA, NATIVE, evmId, solId, nativeId, hlId };
