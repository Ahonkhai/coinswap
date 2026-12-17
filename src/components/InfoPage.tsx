import { brand } from '../config/brand';
import { DocPage } from './DocPage';

const QuestionIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M9.6 9.5a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2-2.4 3.6M12 16.8v.2" />
  </svg>
);

export function HelpPage() {
  const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
  return (
    <DocPage icon={<QuestionIcon />} title="Exchange help" lead="Minimum amounts, fees and how a swap moves from deposit to payout.">
      <h2>Getting a quote</h2>
      <p>
        Pick the coin you want to send and the coin you want to receive, then enter the amount. The site checks current prices
        for that pair and shows an estimate with how long it is valid.
      </p>

      <h2>Minimum and maximum</h2>
      <p>
        Each swap must be worth at least {usd(brand.minSwapUsd)} and at most {usd(brand.maxSwapUsd)}. If you go outside these,
        the exchange shows the exact amount of your coin you can send.
      </p>

      <h2>Fees</h2>
      <p>
        A {brand.feePercent}% swap fee is already included in the estimate. The network fee for sending your payout is deducted
        when it is sent. Rates are floating: the final amount can differ slightly if the market moves before your deposit is
        confirmed.
      </p>

      <h2>Confirmed deposit vs payout</h2>
      <p>
        Your deposit is confirmed once its network has accepted it with enough confirmations. The payout is the separate
        transaction that then sends your new coins to your receiving address. A confirmed deposit does not mean the payout has
        been sent yet.
      </p>

      <h2>Need a hand?</h2>
      <p>
        See <a href="#/support">Contact support</a>.
      </p>
    </DocPage>
  );
}
