import { brand } from '../config/brand';

const pages: Record<string, { title: string; body: string[] }> = {
  help: {
    title: 'Help',
    body: [
      'Pick the coin you want to send and the coin you want to receive, enter the amount and your receiving address, then start the swap.',
      `Rates are floating: the final amount can differ slightly from the estimate if the market moves while your deposit confirms. The ${brand.feePercent}% service fee is already included in the estimate.`,
      `Need a hand? Email ${brand.supportEmail}.`,
    ],
  },
  privacy: { title: 'Privacy Policy', body: ['Placeholder. Replace with your real privacy policy before launch.'] },
  terms: { title: 'Terms of Service', body: ['Placeholder. Replace with your real terms of service before launch.'] },
  legal: { title: 'Legal', body: ['Placeholder. Add company details and licensing information here before launch.'] },
};

export function InfoPage({ slug }: { slug: string }) {
  const p = pages[slug];
  return (
    <section className="page prose">
      <h1>{p.title}</h1>
      {p.body.map((t, i) => <p key={i}>{t}</p>)}
    </section>
  );
}

export const infoSlugs = Object.keys(pages);
