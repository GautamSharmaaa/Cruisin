'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { COPY } from '@/constants/copy';

const colors = ['#58cc02', '#1cb0f6', '#ff4b4b', '#ffc800', '#ce82ff', '#c9a66b'];
/** Where each piece of confetti lands, spread evenly around the bag. */
const confetti = Array.from({ length: 28 }, (_, index) => {
  const angle = (index / 28) * Math.PI * 2;
  const reach = 80 + (index * 37) % 56;
  return {
    color: colors[index % colors.length]!,
    style: {
      '--x': `${Math.round(Math.cos(angle) * reach)}px`,
      '--y': `${Math.round(Math.sin(angle) * reach - 24)}px`,
      '--turn': `${(index % 2 ? 1 : -1) * (180 + (index * 53) % 260)}deg`,
      animationDelay: `${(index % 5) * 30}ms`
    } as CSSProperties
  };
});

const bag = 'M54 82h92a8 8 0 0 1 8 9l-9 69a14 14 0 0 1-14 12H69a14 14 0 0 1-14-12l-9-69a8 8 0 0 1 8-9z';

/**
 * Clothes drop into a bouncing bag while the order is confirmed; on confirmation the bag leaps, a badge pops in
 * and confetti bursts. Styles are in globals.css.
 */
export function OrderConfirmingAnimation({ phase }: { phase: 'working' | 'done' | 'idle' }): ReactNode {
  const [line, setLine] = useState(0);
  useEffect(() => {
    if (phase !== 'working') return;
    const timer = window.setInterval(() => setLine((current) => (current + 1) % COPY.checkout.fastrr.packing.length), 1_800);
    return () => window.clearInterval(timer);
  }, [phase]);

  return (
    <div data-phase={phase} aria-hidden="true" className="order-anim">
      <div className="relative mx-auto h-48 w-52">
        <svg viewBox="0 0 200 190" className="h-full w-full overflow-visible" fill="none" strokeLinecap="round" strokeLinejoin="round">
          <ellipse className="order-anim-shadow" cx="100" cy="180" rx="50" ry="7" fill="#c9a66b" opacity=".18" />
          <g>
            <path className="order-anim-item order-anim-item-1" fill="#1cb0f6" d="M86 22l-18 11 8 15 8-4v26h32V44l8 4 8-15-18-11c-4 11-24 11-28 0z" />
            <g className="order-anim-item order-anim-item-2">
              <rect x="76" y="34" width="48" height="34" rx="6" fill="#ff4b4b" />
              <rect x="72" y="28" width="56" height="13" rx="5" fill="#ff7878" />
            </g>
            <g className="order-anim-item order-anim-item-3">
              <path fill="#ce82ff" d="M82 24h24l20 20-28 28-20-20z" />
              <circle cx="92" cy="36" r="4" fill="#0a0a0a" />
            </g>
          </g>
          <g className="order-anim-bag">
            <path d="M74 90V66a26 26 0 0 1 52 0v24" stroke="#8a6d3f" strokeWidth="11" />
            <path d={bag} fill="#8a6d3f" transform="translate(0 7)" />
            <path d={bag} className="fill-accent-gold" />
            <path d="M62 98l6 52" stroke="#fff" strokeOpacity=".4" strokeWidth="7" />
            <circle cx="74" cy="96" r="5" fill="#8a6d3f" />
            <circle cx="126" cy="96" r="5" fill="#8a6d3f" />
          </g>
          <g className="order-anim-badge">
            <circle cx="100" cy="135" r="30" fill="#46a302" />
            <circle cx="100" cy="129" r="30" fill="#58cc02" />
            <path className="order-anim-check" d="M86 130l10 10 19-21" stroke="#fff" strokeWidth="9" />
          </g>
        </svg>
        {phase === 'done' ? confetti.map((piece, index) => (
          <span key={index} className="order-anim-confetti" style={{ ...piece.style, backgroundColor: piece.color }} />
        )) : null}
      </div>
      {phase === 'idle' ? null : <div className="order-anim-bar mx-auto mt-6 max-w-xs">
        <span className="order-anim-bar-fill" />
        <span className="order-anim-bar-done" />
      </div>}
      {phase === 'working' ? <p key={line} className="order-anim-line mt-4 text-base font-bold text-accent-gold">{COPY.checkout.fastrr.packing[line]}</p> : null}
    </div>
  );
}
