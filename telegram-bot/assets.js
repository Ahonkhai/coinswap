// Asset metadata only. Live market observations and USD references are in market.js.

const asset = (name, network, places, file, tone) => ({
  name,
  network,
  places,
  icon: 'assets/tokens/' + file,
  tone,
});
export const assets = {
  SOL: asset('Solana', 'Solana', 9, 'sol.png', '#9b5cf6'),
  USDC: asset('USD Coin', 'Solana', 6, 'usdc.svg', '#1f8fe0'),
  BTC: asset('Bitcoin', 'Bitcoin', 8, 'btc.svg', '#f08c1a'),
  ETH: asset('Ethereum', 'Ethereum', 18, 'eth.svg', '#5b6ee6'),
  USDT: asset('Tether', 'TRON', 6, 'usdt.svg', '#26a17b'),
  LTC: asset('Litecoin', 'Litecoin', 8, 'ltc.svg', '#4f7fc4'),
  DOGE: asset('Dogecoin', 'Dogecoin', 8, 'doge.svg', '#c9a227'),
  XRP: asset('XRP', 'XRP Ledger', 6, 'xrp.svg', '#7d8ca3'),
  ADA: asset('Cardano', 'Cardano', 6, 'ada.svg', '#2f66e0'),
  XMR: asset('Monero', 'Monero', 12, 'xmr.svg', '#ff6600'),
  GRAM: asset('Gram', 'TON', 9, 'gram.svg', '#0098ea'),
  SHIB: asset('Shiba Inu', 'Ethereum', 18, 'shib.svg', '#db6939'),
  SUI: asset('Sui', 'Sui', 9, 'sui.svg', '#4198db'),
  DAI: asset('Dai', 'Ethereum', 18, 'dai.svg', '#ca8f26'),
};

// `view` is "near" for the send coin in front and "far" for the receive coin behind it.
export const coinArt = (symbol, view) => `assets/minted/${symbol.toLowerCase()}-${view}.webp`;
