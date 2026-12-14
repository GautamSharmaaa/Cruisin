import type { ReactNode } from 'react';
import { COPY } from '@/constants/copy';

/**
 * The site's wordmark inside a hairline ring while the order is confirmed; on confirmation the ring closes and a
 * fine tick is drawn. Uses the wordmark sweep and loading track the site already has; the rest is in globals.css.
 */
export function OrderConfirmingAnimation({ phase }: { phase: 'working' | 'done' | 'idle' }): ReactNode {
  return (
    <div data-phase={phase} aria-hidden="true" className="order-anim">
      <div className="relative mx-auto h-44 w-44">
        <svg viewBox="0 0 160 160" className="h-full w-full overflow-visible" fill="none" strokeLinecap="round" strokeLinejoin="round">
          <circle className="order-anim-glow stroke-accent-gold" cx="80" cy="80" r="74" strokeWidth="1" />
          <circle className="stroke-border" cx="80" cy="80" r="74" strokeWidth="1" />
          <circle className="order-anim-arc stroke-accent-gold" cx="80" cy="80" r="74" strokeWidth="1.5" />
          <path className="order-anim-check stroke-accent-gold" d="M58 82l15 15 30-33" strokeWidth="2" />
        </svg>
        <span className="order-anim-mark absolute inset-0 flex items-center justify-center">
          <span className={'brand-wordmark-script text-[44px] leading-none ' + (phase === 'idle' ? 'text-text-muted' : 'auth-wordmark-motion')}>{COPY.brand.name}</span>
        </span>
      </div>
      {phase === 'idle' ? null : <span className="order-anim-track brand-loading-track mx-auto mt-8 block text-accent-gold" />}
    </div>
  );
}
