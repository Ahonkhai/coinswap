import { useEffect, useMemo, useState } from 'react';
import { assetByKey, networks, type Asset } from '../data/assets';
import { brand } from '../config/brand';
import { buildQuote, fmtAmount, fmtUsd } from '../lib/quote';
import { isValidAddress } from '../lib/address';
import { swapProvider } from '../lib/swapProvider';
import type { PriceMap } from '../lib/prices';
import { blip } from '../lib/sound';
import { TokenSelect } from './TokenSelect';
import { RoutePanel } from './RoutePanel';

interface Props {
  prices: PriceMap;
  pricesLive: boolean;
  quotedAt: number;
  sound: boolean;
}

export function SwapCard({ prices, pricesLive, quotedAt, sound }: Props) {
  const [from, setFrom] = useState<Asset>(assetByKey('SOL'));
  const [to, setTo] = useState<Asset>(assetByKey('ETH'));
  const [amountText, setAmountText] = useState('1');
  const [address, setAddress] = useState('');
  const [touched, setTouched] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const amount = Number(amountText.replace(',', '.'));
  const quote = useMemo(() => buildQuote(from, to, amount, prices, brand.feePercent), [from, to, amount, prices]);

  const ttl = brand.quoteTtlSeconds * 1000;
  const secondsLeft = Math.max(0, Math.ceil((quotedAt + ttl - now) / 1000));
  const validUntil = pricesLive ? new Date(quotedAt + ttl) : null;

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
            <label htmlFor="send-amt">You send</label>
            <span className="muted">on {networks[from.network].name}</span>
          </div>
          <div className="field-main">
            <input
              id="send-amt"
              className="amount"
              inputMode="decimal"
              autoComplete="off"
              value={amountText}
              onChange={(e) => /^[0-9]*[.,]?[0-9]*$/.test(e.target.value) && setAmountText(e.target.value)}
            />
            <TokenSelect label="Coin to send" value={from} exclude={undefined} onChange={(a) => pick('from', a)} />
          </div>
          <div className="field-sub">{quote ? `≈ ${fmtUsd(quote.sendUsd)}` : '\u00a0'}</div>
        </div>

        <button type="button" className="flip" onClick={flip} aria-label="Swap send and receive coins">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M5 2v11M5 13l-3-3M11 14V3M11 3l3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>

        <div className="field">
          <div className="field-top">
            <span>You receive (estimate)</span>
            <span className="muted">on {networks[to.network].name}</span>
          </div>
          <div className="field-main">
            <output className="amount" title={quote ? String(quote.receive) : ''}>
              {quote ? fmtAmount(quote.receive, to.decimals) : '—'}
            </output>
            <TokenSelect label="Coin to receive" value={to} onChange={(a) => pick('to', a)} />
          </div>
          <div className="field-sub">{quote ? `≈ ${fmtUsd(quote.receiveUsd)}` : '\u00a0'}</div>
        </div>

        <dl className="terms">
          <div>
            <dt>Floating rate</dt>
            <dd>{quote ? `1 ${from.symbol} ≈ ${fmtAmount(quote.rate, to.decimals)} ${to.symbol}` : pricesLive ? 'Enter an amount' : 'Loading prices…'}</dd>
          </div>
          <div>
            <dt>Service fee</dt>
            <dd>{brand.feePercent}% (included)</dd>
          </div>
        </dl>

        <div className="addr">
          <label htmlFor="addr">
            Your {to.symbol} address <span className="muted">· {networks[to.network].name} network</span>
          </label>
          <input
            id="addr"
            className={showAddrError ? 'invalid' : addrOk ? 'valid' : ''}
            placeholder={networks[to.network].addressHint}
            spellCheck={false}
            autoComplete="off"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={showAddrError}
            aria-describedby="addr-msg"
          />
          <small id="addr-msg" className={showAddrError ? 'error' : 'muted'}>
            {showAddrError
              ? `That doesn't look like a ${networks[to.network].name} address.`
              : `Double-check it: coins sent to a wrong address can't be recovered.`}
          </small>
        </div>

        {!swapProvider.live && <p className="notice">New swaps are temporarily unavailable.</p>}
        {status && <p className="notice" role="status">{status}</p>}

        <button type="submit" className="cta" disabled={!canSwap}>
          Start swap
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </form>

      <RoutePanel from={from} to={to} secondsLeft={pricesLive ? secondsLeft : 0} validUntil={validUntil} />
    </div>
  );
}
