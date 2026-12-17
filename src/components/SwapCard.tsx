import { useEffect, useMemo, useState } from 'react';
import { assetByKey, chainDecimalsOf, networks, type Asset } from '../data/assets';
import { brand } from '../config/brand';
import { buildQuote, fmtAmount, fmtUsd } from '../lib/quote';
import { isValidAddress } from '../lib/address';
import { swapProvider } from '../lib/swapProvider';
import type { PriceMap } from '../lib/prices';
import { blip } from '../lib/sound';
import { TokenSelect } from './TokenSelect';
import { RoutePanel } from './RoutePanel';
import { TokenIcon } from './TokenIcon';
import { NetworkSelect } from './NetworkSelect';

// Full precision, capped at what the coin supports on-chain.
// (Numbers carry ~16 significant digits, so very long tails are approximate.)
function fullPrecision(n: number, asset: Asset) {
  return n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: Math.min(18, chainDecimalsOf(asset.coinId)) });
}

const SendIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><rect x="2" y="3" width="12" height="11" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 11V6M5.8 8 8 5.8 10.2 8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
const ReceiveIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><rect x="2" y="3" width="12" height="11" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 5.8v5M5.8 8.8 8 11l2.2-2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

function WalletArt({ asset }: { asset: Asset }) {
  return (
    <span className="wallet-art" aria-hidden>
      <svg viewBox="0 0 48 34" width="48" height="34">
        <rect x="2" y="8" width="38" height="24" rx="4" fill="var(--wallet)" />
        <rect x="6" y="4" width="30" height="8" rx="2" fill="var(--wallet-2)" />
        <rect x="28" y="16" width="14" height="9" rx="3" fill="var(--wallet-2)" />
        <circle cx="33" cy="20.5" r="1.8" fill="var(--wallet)" />
        <circle cx="32" cy="8" r="6" fill="#fff" />
        <path d="M32 4.6v6M29.4 8.2 32 10.8l2.6-2.6" fill="none" stroke="#2c5a43" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="wallet-coin"><TokenIcon asset={asset} size={16} showNetwork={false} /></span>
    </span>
  );
}

interface Props {
  prices: PriceMap;
  pricesLive: boolean;
  quotedAt: number;
  sound: boolean;
  onPairChange?: (from: Asset, to: Asset) => void;
  onQuoteProblem?: (problem: boolean) => void;
  pricesDown?: boolean;
  checking?: boolean; // fresh prices for this pair are being fetched
}

// Round a limit so the suggested amount is always inside it.
function roundLimit(n: number, decimals: number, dir: 'up' | 'down') {
  const f = 10 ** decimals;
  const v = dir === 'down' ? Math.floor(n * f) / f : Math.ceil(n * f) / f;
  return v.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: decimals });
}

export function SwapCard({ prices, pricesLive, quotedAt, sound, onPairChange, onQuoteProblem, pricesDown = false, checking = false }: Props) {
  const [from, setFrom] = useState<Asset>(assetByKey('SOL'));
  const [to, setTo] = useState<Asset>(assetByKey('ETH'));

  useEffect(() => {
    onPairChange?.(from, to);
  }, [from, to, onPairChange]);
  const [amountText, setAmountText] = useState('1.00');
  const [address, setAddress] = useState('');
  const [touched, setTouched] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const amount = Number(amountText.replace(',', '.'));
  const rawQuote = useMemo(() => buildQuote(from, to, amount, prices, brand.feePercent), [from, to, amount, prices]);

  // Per-swap limits, converted into the coin being sent.
  const fromPrice = prices[from.coingeckoId]?.usd ?? 0;
  const toPrice = prices[to.coingeckoId]?.usd ?? 0;
  const places = Math.min(8, chainDecimalsOf(from.coinId));
  let limitMsg: string | null = null;
  if (!checking && amount > 0 && fromPrice > 0) {
    const usd = amount * fromPrice;
    if (usd > brand.maxSwapUsd) limitMsg = `Too large. Send at most ${roundLimit(brand.maxSwapUsd / fromPrice, places, 'down')} ${from.symbol}.`;
    else if (usd < brand.minSwapUsd) limitMsg = `Too small. Send at least ${roundLimit(brand.minSwapUsd / fromPrice, places, 'up')} ${from.symbol}.`;
  }
  const noPairQuote = !checking && amount > 0 && (pricesLive || pricesDown) && (!fromPrice || !toPrice);
  const quote = limitMsg || checking ? null : rawQuote; // no quote until this pair's prices are confirmed
  const quoteProblem = !!limitMsg || noPairQuote;
  const pending = amount > 0 && !quote; // something typed, but no quote to show

  useEffect(() => {
    onQuoteProblem?.(quoteProblem);
  }, [quoteProblem, onQuoteProblem]);

  const ttl = brand.quoteTtlSeconds * 1000;
  void now; // re-render each second keeps the clock fresh
  const validUntil = quote && pricesLive ? new Date(quotedAt + ttl) : null;

  const addrOk = isValidAddress(to.network, address);
  const showAddrError = touched && address.length > 0 && !addrOk;
  const canSwap = !!quote && addrOk && swapProvider.live;

  function flip() {
    blip(sound, 520);
    setFrom(to);
    setTo(from);
    if (quote) setAmountText(String(Number(quote.receive.toPrecision(6))));
    setAddress('');
    setTouched(false);
  }

  function pick(side: 'from' | 'to', a: Asset) {
    blip(sound);
    if (side === 'from') {
      if (a.key === to.key) setTo(from);
      setFrom(a);
    } else {
      if (a.key === from.key) setFrom(to);
      setTo(a);
      setAddress('');
      setTouched(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!quote || !addrOk) return;
    try {
      const order = await swapProvider.createOrder({ from, to, amount, receiveAddress: address.trim() });
      blip(sound, 880);
      setStatus(`Order ${order.id} created. Send ${amount} ${from.symbol} to ${order.depositAddress}.`);
    } catch (err) {
      setStatus((err as Error).message);
    }
  }

  return (
    <div className="exchange">
      <form className="swap" onSubmit={submit} noValidate>
        <div className="field">
          <div className="field-top">
            <label htmlFor="send-amt"><SendIcon /> You send</label>
          </div>
          <div className="field-main">
            <input
              id="send-amt"
              className={`amount${limitMsg ? ' over' : ''}`}
              aria-invalid={!!limitMsg}
              aria-describedby="limit-msg"
              inputMode="decimal"
              autoComplete="off"
              value={amountText}
              onChange={(e) => /^[0-9]*[.,]?[0-9]*$/.test(e.target.value) && setAmountText(e.target.value)}
            />
            <TokenSelect label="Coin to send" title="Send coin" value={from} onChange={(a) => pick('from', a)} />
          </div>
          <div className="field-sub">
            <span>{quote ? `≈ ${fmtUsd(quote.sendUsd)}` : pending ? '—' : '\u00a0'}</span>
            <NetworkSelect asset={from} label="Send network" onChange={(a) => pick('from', a)} />
          </div>
        </div>

        <button type="button" className="flip" onClick={flip} aria-label="Swap send and receive coins">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M5 2v11M5 13l-3-3M11 14V3M11 3l3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>

        <div className="field">
          <div className="field-top">
            <span><ReceiveIcon /> Receive estimate</span>
          </div>
          <div className="field-main">
            <output className="amount scroll" title={quote ? String(quote.receive) : ''}>
              {quote ? fullPrecision(quote.receive, to) : '—'}
            </output>
            <TokenSelect label="Coin to receive" title="Receive coin" value={to} onChange={(a) => pick('to', a)} />
          </div>
          <div className="field-sub">
            <span>{quote ? `≈ ${fmtUsd(quote.receiveUsd)}` : pending ? '—' : '\u00a0'}</span>
            <NetworkSelect asset={to} label="Receive network" onChange={(a) => pick('to', a)} />
          </div>
        </div>

        <dl className="terms">
          <div>
            <dt>Floating rate</dt>
            <dd>{quote ? `1 ${from.symbol} ≈ ${fmtAmount(quote.rate, 12)} ${to.symbol}` : '—'}</dd>
          </div>
          <div>
            <dt>Swap fee</dt>
            <dd>{quote ? `${brand.feePercent}% fee` : '—'}</dd>
          </div>
        </dl>

        <div className="addr">
          <div className="addr-head">
            <WalletArt asset={to} />
            <label htmlFor="addr">
              <strong>{to.symbol} receiving address</strong>
              <span>{networks[to.network].name} network</span>
            </label>
          </div>
          <input
            id="addr"
            className={showAddrError ? 'invalid' : addrOk ? 'valid' : ''}
            placeholder={`Your ${to.symbol} wallet address`}
            spellCheck={false}
            autoComplete="off"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={showAddrError}
            aria-describedby="addr-msg"
          />
          <small id="addr-msg" className="error" aria-live="polite">
            {showAddrError ? `That doesn't look like a ${networks[to.network].name} address.` : ''}
          </small>
        </div>

        {(limitMsg || noPairQuote) && (
          <p id="limit-msg" className={`limit-msg${limitMsg ? ' bad' : ''}`} role="alert">
            {limitMsg ?? 'No current quote for this pair.'}
          </p>
        )}
        <p className="notice" role="status">{status ?? (!swapProvider.live ? 'New swaps are temporarily unavailable.' : '\u00a0')}</p>

        <button type="submit" className="cta" disabled={!canSwap}>
          Swap
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </form>

      <RoutePanel from={from} to={to} amount={amount} quote={quote} validUntil={validUntil} />
    </div>
  );
}
