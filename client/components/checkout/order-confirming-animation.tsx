import type { ReactNode } from 'react';

/** Pieces drop into the bag while the order is confirmed; a tick is drawn when it is. Styles are in globals.css. */
export function OrderConfirmingAnimation({ phase }: { phase: 'working' | 'done' | 'idle' }): ReactNode {
  return (
    <svg viewBox="0 0 160 160" data-phase={phase} aria-hidden="true" className="order-anim mx-auto h-40 w-40 overflow-visible" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="80" cy="80" r="72" className="stroke-border" strokeWidth="2" />
      <circle cx="80" cy="80" r="72" className="order-anim-ring stroke-accent-gold" strokeWidth="3" />
      <g className="stroke-accent-gold" strokeWidth="2">
        {/* a tee, a shoe box and a price tag */}
        <path className="order-anim-item order-anim-item-1" d="M72 34l-9 6 4 8 4-2v13h18V46l4 2 4-8-9-6c-2 6-14 6-16 0z" />
        <path className="order-anim-item order-anim-item-2" d="M66 40h28v8H66zM69 48h22v12H69z" />
        <path className="order-anim-item order-anim-item-3" d="M70 34h14l10 10-15 15-9-10zM77 41h.1" />
      </g>
      <g className="order-anim-bag stroke-accent-gold" strokeWidth="3">
        <path className="fill-background-primary" d="M48 70h64l-5 46a7 7 0 0 1-7 6H60a7 7 0 0 1-7-6z" />
        <path d="M65 80V66a15 15 0 0 1 30 0v14" />
      </g>
      <path className="order-anim-check stroke-success" strokeWidth="5" d="M66 100l10 10 19-21" />
    </svg>
  );
}
