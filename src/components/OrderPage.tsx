import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { errorMessage, explorerUrl, getOrder, type PublicOrder, type PublicStatus, type ServerConfig } from '../lib/api';
import { networks, type NetworkId } from '../data/assets';
import { tokenIconUrl } from './TokenIcon';

const STEPS: { key: PublicStatus; label: string }[] = [
  { key: 'awaiting_deposit', label: 'Deposit' },
  { key: 'confirming', label: 'Confirming' },
  { key: 'exchanging', label: 'Exchanging' },
  { key: 'sending', label: 'Sending' },
  { key: 'complete', label: 'Complete' },
];

const netName = (n: string) => networks[n as NetworkId]?.name ?? n;

function useCountdown(until: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((until - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy-btn"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'Copied' : label}
    </button>
  );
}

function Qr({ value }: { value: string }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    QRCode.toString(value, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#10231a', light: '#ffffff' } }).then(setSvg);
  }, [value]);
  return <div className="qr" aria-label="QR code of the deposit address" role="img" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** QR payload: a payment URI where wallets understand one, otherwise the plain address. */
function qrValue(o: PublicOrder) {
  if (o.from.network === 'ton') {
    // ton://transfer link (Tonkeeper and other TON wallets); amount in nanograms.
    const [w, f = ''] = o.sendAmount.split('.');
    const nano = (BigInt(w) * 1_000_000_000n + BigInt((f + '000000000').slice(0, 9))).toString();
    return `ton://transfer/${o.depositAddress}?amount=${nano}`;
  }
  // Monero URI (Feather, Cake, Monerujo, the GUI wallet); amount in XMR.
  if (o.from.network === 'monero') return `monero:${o.depositAddress}?tx_amount=${o.sendAmount}`;
  const scheme = { bitcoin: 'bitcoin', litecoin: 'litecoin', dogecoin: 'dogecoin' }[o.from.network];
  if (scheme) return `${scheme}:${o.depositAddress}?amount=${o.sendAmount}`;
  return o.depositAddress;
}

export function OrderPage({ id, token, server }: { id: number; token: string; server: ServerConfig | null }) {
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const { order } = await getOrder(id, token);
        if (stop) return;
        setOrder(order);
        setError(null);
        const done = ['complete', 'expired', 'refunded'].includes(order.status);
        if (!done) timer = setTimeout(load, order.status === 'awaiting_deposit' ? 10_000 : 5_000);
      } catch (e) {
        if (stop) return;
        setError(errorMessage(e));
        timer = setTimeout(load, 15_000);
      }
    };
    load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id, token]);

  const countdown = useCountdown(order?.expiresAt ?? 0);
  const mode = server?.network ?? 'mainnet';

  if (!order) {
    return (
      <section className="doc">
        <h1>Swap #{id}</h1>
        <div className="doc-card"><p>{error ?? 'Loading your order…'}</p></div>
        <a className="doc-back" href="#/">Back to exchange</a>
      </section>
    );
  }

  // When complete, every step (including the last) shows a checkmark.
  const stepIndex = order.status === 'complete' ? STEPS.length : STEPS.findIndex((s) => s.key === order.status);
  const txUrl = order.payoutTxid
    ? (explorerUrl(order.to.network, mode, 'tx', order.payoutTxid) ?? explorerUrl(order.to.network, mode, 'address', order.recipient))
    : null;

  return (
    <section className="doc order">
      <div className="order-title">
        <h1>Swap #{order.id}</h1>
        <span className={`order-pill ${order.status}`}>{statusLabel(order.status)}</span>
      </div>
      <p className="doc-lead">
        {order.sendAmount} {order.from.symbol} on {netName(order.from.network)} → {order.to.symbol} on {netName(order.to.network)}
      </p>

      {stepIndex >= 0 && (
        <ol className="steps" aria-label="Progress">
          {STEPS.map((s, i) => (
            <li key={s.key} className={i < stepIndex ? 'done' : i === stepIndex ? 'current' : ''} aria-current={i === stepIndex ? 'step' : undefined}>
              <span className="step-dot" aria-hidden>{i < stepIndex ? '✓' : i + 1}</span>
              {s.label}
            </li>
          ))}
        </ol>
      )}

      <div className="doc-card">
        {order.status === 'awaiting_deposit' && (
          <div className="deposit">
            <div className="deposit-text">
              <h2>Send exactly</h2>
              <p className="deposit-amount">
                <img src={tokenIconUrl(order.from.symbol)} alt="" width="28" height="28" />
                <strong>{order.sendAmount} {order.from.symbol}</strong>
                <Copy text={order.sendAmount} />
              </p>
              <p className="doc-muted">on the <strong>{netName(order.from.network)}</strong> network, to this address:</p>
              <p className="deposit-address">
                <code>{order.depositAddress}</code>
                <Copy text={order.depositAddress} />
              </p>
              {order.depositTag && (
                <div className="deposit-tag">
                  <p className="doc-muted">
                    <strong>and include this destination tag</strong> (also called a memo). Without it your deposit can’t be matched to this order.
                  </p>
                  <p className="deposit-address">
                    <code>{order.depositTag}</code>
                    <Copy text={order.depositTag} />
                  </p>
                </div>
              )}
              <p className="deposit-warn">
                Send only {order.from.symbol} on {netName(order.from.network)}. Any other coin or network will be lost.
              </p>
              <p className="doc-muted">Send within <strong>{countdown}</strong>. The rate floats until your deposit is confirmed.</p>
            </div>
            <Qr value={qrValue(order)} />
          </div>
        )}

        {order.status === 'confirming' && (
          <>
            <h2>Deposit received</h2>
            <p>We see {order.depositSeen} {order.from.symbol}. Waiting for network confirmations; this page updates by itself.</p>
          </>
        )}
        {(order.status === 'exchanging' || order.status === 'sending') && (
          <>
            <h2>{order.status === 'exchanging' ? 'Exchanging' : 'Sending your coins'}</h2>
            <p>Your deposit of {order.depositAmount} {order.from.symbol} is confirmed. Your {order.to.symbol} is on its way.</p>
          </>
        )}
        {order.status === 'complete' && (
          <>
            <h2>Swap complete</h2>
            <p>
              We sent <strong>{order.payoutAmount} {order.to.symbol}</strong> to your address.
              {txUrl && <> <a href={txUrl} target="_blank" rel="noreferrer">{order.to.network === 'ton' ? 'View your wallet' : 'View the transaction'}</a>.</>}
            </p>
          </>
        )}
        {order.status === 'on_hold' && (
          <>
            <h2>Your order is being checked</h2>
            <p>Our team needs to look at this order before it can continue. Your funds are safe. <a href="#/support">Contact support</a> with your order number #{order.id} if you have questions.</p>
          </>
        )}
        {order.status === 'expired' && (
          <>
            <h2>Order expired</h2>
            <p>No deposit arrived in time. If you sent funds anyway, <a href="#/support">contact support</a> with order #{order.id}. Late deposits are reviewed by our team.</p>
          </>
        )}
        {order.status === 'refunded' && (
          <>
            <h2>Refunded</h2>
            <p>This order was refunded. <a href="#/support">Contact support</a> if you have questions.</p>
          </>
        )}

        <dl className="order-details">
          <div><dt>You send</dt><dd>{order.depositAmount ?? order.sendAmount} {order.from.symbol}</dd></div>
          <div><dt>{order.payoutAmount ? 'You receive' : 'Estimated receive'}</dt><dd>{order.payoutAmount ?? order.estimatedReceive} {order.to.symbol}</dd></div>
          <div><dt>Receiving address</dt><dd className="mono">{order.recipient}</dd></div>
          {order.recipientTag && <div><dt>Destination tag</dt><dd className="mono">{order.recipientTag}</dd></div>}
          {order.recipientMemo && <div><dt>Memo</dt><dd>{order.recipientMemo}</dd></div>}
          <div><dt>Created</dt><dd>{new Date(order.createdAt).toLocaleString()}</dd></div>
        </dl>
        {error && <p className="deposit-warn">{error}</p>}
      </div>

      <p className="order-private">
        <strong>Keep this page’s link private.</strong> Anyone with it can view this order. <Copy text={window.location.href} label="Copy link" />
      </p>
      <a className="doc-back" href="#/">Back to exchange</a>
    </section>
  );
}

function statusLabel(s: PublicStatus) {
  return {
    awaiting_deposit: 'Waiting for deposit',
    confirming: 'Confirming',
    exchanging: 'Exchanging',
    sending: 'Sending',
    complete: 'Complete',
    on_hold: 'On hold',
    expired: 'Expired',
    refunded: 'Refunded',
  }[s];
}
