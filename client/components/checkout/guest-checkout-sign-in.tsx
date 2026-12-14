'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useAuthSuccess } from '@/hooks/useAuth';
import type { FastrrGuestClaimResult } from '@/hooks/useCheckout';
import { api, ApiRequestError } from '@/lib/api';
import { onFastrrClose } from '@/lib/fastrr';
import { forgetGuestCheckout, rememberedGuestCheckout } from '@/lib/guest-checkout';
import { useAuthStore } from '@/store/authStore';
import type { ApiEnvelope } from '@/types/api.types';

/** Confirmation can trail the window closing by a few seconds. */
const askAgainMs = 3_000;
const asksAfterClose = 12;

/**
 * Signs a shopper in after a signed-out Fastrr order even when Fastrr does not send them back to the
 * confirmation page, for example when they close its window on the thank-you screen.
 */
export function GuestCheckoutSignIn(): null {
  const user = useAuthStore((state) => state.user);
  const initialized = useAuthStore((state) => state.isInitialized);
  const pathname = usePathname();
  const router = useRouter();
  const onAuthSuccess = useAuthSuccess();
  // The confirmation page signs in by itself.
  const watching = initialized && !user && pathname !== '/checkout/fastrr';

  useEffect(() => {
    if (user) forgetGuestCheckout();
  }, [user]);

  useEffect(() => {
    if (!watching) return;
    let stopped = false;
    let asking = false;
    let timer: number | undefined;
    const check = async (asks: number): Promise<void> => {
      window.clearTimeout(timer);
      const orderId = rememberedGuestCheckout();
      if (!orderId || asking || stopped) return;
      asking = true;
      try {
        const result = (await api.post<ApiEnvelope<FastrrGuestClaimResult>>('/fastrr/checkout/guest/' + orderId + '/claim')).data.data;
        if (result.state === 'pending') {
          if (asks > 1 && !stopped) timer = window.setTimeout(() => void check(asks - 1), askAgainMs);
          return;
        }
        forgetGuestCheckout();
        if (result.state === 'expired') return;
        if (result.signedIn && result.user && result.accessToken) await onAuthSuccess({ user: result.user, accessToken: result.accessToken });
        router.push('/checkout/fastrr?order=' + encodeURIComponent(orderId));
      } catch (error) {
        // This browser holds no claim for it any more.
        if (error instanceof ApiRequestError && error.status === 404) forgetGuestCheckout();
      } finally {
        asking = false;
      }
    };
    const returned = (): void => { if (document.visibilityState === 'visible') void check(1); };
    const stopListening = onFastrrClose(() => void check(asksAfterClose));
    document.addEventListener('visibilitychange', returned);
    void check(1);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stopListening();
      document.removeEventListener('visibilitychange', returned);
    };
    // onAuthSuccess and router are read when a check runs; restarting on their identity would drop a retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watching]);

  return null;
}
