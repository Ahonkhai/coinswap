import { brand } from '../config/brand';
import { API_URL } from '../lib/api';

// Swaps are live when the site is built with a swap server address (VITE_API_URL).
const SWAPS_LIVE = !!API_URL;
import { DocPage, PlaneIcon, ShieldIcon } from './DocPage';

const ClipboardIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <rect x="6" y="4.5" width="12" height="16" rx="2" />
    <rect x="9" y="3" width="6" height="3.5" rx="1" />
  </svg>
);

const ReceiptIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
    <rect x="5" y="3" width="14" height="18" rx="2" />
    <path d="M14 9.2c-.3-.7-1-1.2-2-1.2-1.2 0-2 .6-2 1.5 0 2 4 1.1 4 3.2 0 .9-.9 1.5-2 1.5-1 0-1.8-.5-2-1.3M12 7v1M12 14.2v1" strokeWidth="1.5" />
  </svg>
);

const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

// Like the Privacy page, this describes the site as it actually works:
// prices from CoinGecko in the browser; orders and payouts on our own server
// once it is connected (SWAPS_LIVE). No Telegram bot.
export function LegalPage() {
  return (
    <DocPage icon={<ReceiptIcon />} title="Legal notice" lead="Custody, privacy and the limits of a quote.">
      <h2>Identity and custody</h2>
      <p>
        Quotes do not move funds.{' '}
        {SWAPS_LIVE
          ? <>When you open a swap, each order gets its own deposit address. {brand.displayName} holds your deposit once it arrives, and sends the payout from its own wallets, usually automatically once the deposit is confirmed. Some orders are checked by our team first.</>
          : <>Website swaps are not open yet. When they are, each order will get its own deposit address and the payout will be sent from our wallets.</>}{' '}
        A confirmed deposit does not mean the payout has been sent: the order page shows each step.
      </p>

      <h2>Browser storage</h2>
      <p>
        While you are only getting a quote, your receiving address stays in the tab and is not sent anywhere. The site stores
        only your theme and sound settings in your browser. Your private order link is not stored by the site: save it yourself.
        Copying an address or other details puts them on your clipboard.
      </p>

      <h2>Who sees a request</h2>
      <p>
        To price a pair, your browser asks CoinGecko for the current prices of the two selected coins. CoinGecko can see your IP
        address and the coins requested, but not your amount or address; the quote is calculated in your browser. The site's
        host can see your IP address when you load the page.
        {SWAPS_LIVE && <> When you open a swap, your browser sends the pair, the amount and your receiving address to the {brand.displayName} server, which also sees your IP address. The server keeps the order (addresses, amounts and transaction IDs) to process and support it.</>}
      </p>

      <h2>Telegram</h2>
      <p>
        The site links to our Telegram news channel and to support on Telegram. Messages you send there go through Telegram and
        are seen by the support team. Never send a recovery phrase or private key.
      </p>

      <h2>Market data</h2>
      <p>
        CoinGecko is a data source, not an execution partner. Prices may differ across exchanges and venues. See the{' '}
        <a href="#/terms">Terms of Service</a> for the limits of an estimate.
      </p>
    </DocPage>
  );
}

export function SupportPage() {
  const handle = brand.supportTelegram;
  return (
    <DocPage icon={<PlaneIcon />} title="Contact support" lead="Get help with a deposit, a payout or an order that looks wrong.">
      <h2>Already sent funds?</h2>
      <p>
        First, reopen your private order page and compare its status with the transaction in your wallet. If the network,
        address, amount or comment does not match, do not send another payment.
      </p>

      <h2>What to include</h2>
      <p>
        Tell the desk which coin and network you used, the amount, and what the order page says. If you sent a payment,
        include the public transaction ID from your wallet so the desk can identify it.
      </p>
      <p>
        <strong>Keep your order link private.</strong> Give us your order number, not the link, and don't post screenshots of
        it. Never share a recovery phrase or private key: our team will never ask for them.
      </p>

      <h2>How to reach us</h2>
      <p>
        <strong>Live chat:</strong> tap the chat bubble at the bottom right of any page. It's the fastest way to reach us.
      </p>
      {brand.supportEmail && (
        <p>
          <strong>Email:</strong> <a href={`mailto:${brand.supportEmail}`}>{brand.supportEmail}</a>
        </p>
      )}
      {handle && (
        <p>
          <a href={`https://t.me/${handle}`} target="_blank" rel="noreferrer">Contact support on Telegram</a>
          <span className="doc-muted"> · @{handle}</span>
        </p>
      )}

      <h2>Just checking a quote?</h2>
      <p>
        See <a href="#/help">Exchange help</a> for minimum amounts, fees and the difference between a confirmed deposit and a
        payout.
      </p>
    </DocPage>
  );
}

// Describes what this site actually sends today. Update it when swaps go live
// or if prices start coming through your own server instead of the browser.
export function PrivacyPage() {
  return (
    <DocPage icon={<ShieldIcon />} title="Privacy" lead="What leaves your browser when you check a price or open an order.">
      <h2>When you check a price</h2>
      <p>
        Your browser asks our price provider, CoinGecko, for the current prices of the two coins you picked. CoinGecko can see
        your IP address and which coins were requested, but not the amount you typed or your receiving address: the quote is
        calculated in your browser. The site's host can also see your IP address when you load the page.
      </p>

      <h2>When you open a swap</h2>
      {SWAPS_LIVE ? (
        <p>
          Your browser sends the two coins, the amount and your receiving address to the {brand.displayName} server, which also
          sees your IP address. The server keeps the order (addresses, amounts and transaction IDs) to process the payout and
          help with support. You get a private order link: anyone with it can view the order, so save it somewhere private and
          keep it out of shared screenshots.
        </p>
      ) : (
        <p>
          Opening swaps is not available yet. When it is, the server will receive the coins, amount and receiving address needed
          for the payout, and this section will explain how order links work.
        </p>
      )}

      <h2>On a shared device</h2>
      <p>
        The site remembers your light or dark theme and your sound setting in your browser. If you copy a payment address or
        other details, they are also on the device clipboard. Closing the tab does not erase clipboard copies.
      </p>

      <h2>If you use live chat or email</h2>
      <p>
        Live chat messages are stored on the {brand.displayName} server so our support team can read and answer them, and a
        private key to your chat is kept in your browser so you can return to it. When you write, our team may get a short
        notification with the start of your message. Email goes through our email provider. Only send what we need to help:
        never a recovery phrase or private key.
      </p>

      <h2>If you use Telegram</h2>
      <p>
        Using the website does not require a Telegram account. If you follow our news channel or contact support, what you
        send in chat goes through Telegram. The <a href="#/legal">legal notice</a> explains third-party services.
      </p>
    </DocPage>
  );
}

export function TermsPage() {
  const ttl = brand.quoteTtlSeconds;
  return (
    <DocPage icon={<ClipboardIcon />} title="Terms of Service" lead="What the estimate includes and what to check before sending funds.">
      <h2>What you can do here</h2>
      <p>
        Use {brand.displayName} to compare spot prices and review an estimated swap amount. A quote does not place an order,
        reserve a rate or move funds.
      </p>

      <h2>Prices and timing</h2>
      <p>
        Both coins in a pair are priced from the same provider, CoinGecko; we never combine prices from two providers to make a
        pair. Prices for a pair are checked when you select it and refreshed every {ttl} seconds; each estimate shows how long
        it is valid. If current prices are unavailable, there is no estimate. The estimate deducts a {brand.feePercent}% fee
        from the gross receive amount, so the quoted receive amount is after that fee. Receive amounts are rounded down to the
        smallest unit of the coin, so the estimate never shows more than the calculation gives. Estimates exclude network fees
        and slippage, and you may not be able to trade at the displayed price. Each swap must be worth between{' '}
        {usd(brand.minSwapUsd)} and {usd(brand.maxSwapUsd)}. See the <a href="#/legal">legal notice</a> for data sources and
        limitations.
      </p>

      <h2>Accounts and funds</h2>
      <p>
        Quotes do not connect your wallet. When website swaps are open, you will review the recipient and confirm the order
        here, then pay only the deposit address and network shown for that order, including any required comment. Never enter
        a private key or recovery phrase.
      </p>

      <h2>Your use</h2>
      <p>
        Use the tool only where and as permitted by applicable law. Check the asset, network, actual fees and terms of any
        service you use for a real transaction. Prices and estimates are information, not financial or investment advice.
      </p>

      <h2>Availability</h2>
      <p>
        Market feeds can be delayed, interrupted or incorrect. No price or execution time is guaranteed. Nothing in these terms
        limits rights that cannot be waived under applicable law. The <a href="#/legal">legal notice</a> explains data handling
        and third-party services.
      </p>
    </DocPage>
  );
}
