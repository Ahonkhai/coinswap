// Everything brand-specific lives here so a rename is a one-file change.
export const brand = {
  name: 'coinswap',
  displayName: 'Coinswap',
  headline: 'Blazingly fast crypto exchange',
  feePercent: 0.3,
  quoteTtlSeconds: 30,
  // Per-swap limits, in US dollars of the coin being sent.
  minSwapUsd: 10,
  maxSwapUsd: 100_000,
  telegramUrl: 'https://t.me/coinswapnews',
  // Telegram username customers message for help (without the @).
  // Make sure YOU control this account before going live.
  supportTelegram: 'CswapSupport',
  supportEmail: 'support@example.com', // TODO
};
