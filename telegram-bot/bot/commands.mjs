// [FBP] fbp-backend · Private chat commands and fresh market rankings.
import { assets } from '../assets.js';
import { fresh } from '../market-snapshot.js';
import { bold, code, rich } from './card-text.mjs';

export const commands = [
  { command: 'swap', description: 'Compare a pair and review an estimate' },
  { command: 'top', description: 'Biggest price moves in 24h' },
  { command: 'status', description: 'Check your draft and open live status' },
  { command: 'cancel', description: 'Stop this swap' },
  { command: 'help', description: 'See commands' },
];
export const help = rich(
  bold('Coinswap commands'),
  '\n',
  commands
    .slice(0, -1)
    .map(({ command, description }) => `/${command} — ${description}`)
    .join('\n'),
  '\n\nQuote shortcuts\n',
  code('/swap 1 SOL USDC'),
  '\n',
  code('/swap 0.1 XMR BTC'),
  '\n\nReview a draft for its private live-status link. Mute alerts to keep automatic card updates without extra messages. No coins are sent.',
);

const percent = new Intl.NumberFormat('en', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });

export function top(rows, now) {
  // Both sources publish rolling USD moves. Prefer CoinGecko, but only rank each symbol once.
  const moves = new Map();
  for (const row of rows) {
    if (!Object.hasOwn(assets, row.symbol) || !fresh(row, now) || !Number.isFinite(row.change)) continue;
    if (row.source !== 'CoinGecko' && row.source !== 'Bitstamp') continue;
    const prev = moves.get(row.symbol);
    if (!prev || (row.source === prev.source ? row.time > prev.time : row.source === 'CoinGecko'))
      moves.set(row.symbol, row);
  }
  const ranked = [...moves.values()]
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.symbol.localeCompare(b.symbol))
    .slice(0, 6);
  if (!ranked.length) return 'No 24h prices right now. Try /top later.';
  // These are signed changes, not intraday histories. Share one zero line and scale.
  const peak = Math.abs(ranked[0].change);
  const chart = ranked
    .map(({ symbol, change }) => {
      const bars = '━'.repeat(change === 0 ? 0 : Math.max(1, Math.round((Math.abs(change) / peak) * 5)));
      const left = (change < 0 ? bars : '').padStart(5),
        right = (change > 0 ? bars : '').padEnd(5);
      return `${symbol.padEnd(4)} ${left}│${right} ${percent.format(change)}%`;
    })
    .join('\n');
  const all = [...moves.values()],
    up = all.filter((r) => r.change > 0).length,
    down = all.filter((r) => r.change < 0).length;
  // Breadth of *all* covered coins, not a sentiment claim based on the six outliers.
  const mood =
    all.length < 3
      ? 'Limited coverage'
      : up * 5 >= all.length * 3
        ? 'Rising'
        : down * 5 >= all.length * 3
          ? 'Falling'
          : 'Mixed';
  return rich(
    bold('Biggest moves · 24h'),
    '\n',
    { type: 'pre', text: chart },
    '\n',
    'Market mood:',
    ' ',
    bold(mood),
    `\n${up} up · ${down} down · ${all.length - up - down} flat`,
  );
}
