import type { ReactNode } from 'react';

// Shared layout for text pages (Support, Privacy, …): icon tile, title,
// one-line summary, a divider, and the content in a card.
export function DocPage({ icon, title, lead, children }: { icon?: ReactNode; title: string; lead?: string; children: ReactNode }) {
  return (
    <section className="doc">
      {icon && <span className="doc-icon" aria-hidden>{icon}</span>}
      <h1>{title}</h1>
      {lead && <p className="doc-lead">{lead}</p>}
      <div className="doc-card">{children}</div>
      <a className="doc-back" href="#/">Back to exchange</a>
    </section>
  );
}

export const PlaneIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24">
    <path d="M21 4 3 11l6 2.2M21 4l-3 16-6.5-5M21 4 9 13.2m0 0V19l2.5-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
  </svg>
);

export const ShieldIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24">
    <path d="M12 3 5 6v5.5c0 4.3 3 8 7 9.5 4-1.5 7-5.2 7-9.5V6z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    <path d="m12.8 8.5-2.3 3.6h3l-2.3 3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
