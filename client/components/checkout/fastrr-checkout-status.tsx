'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { COPY } from '@/constants/copy';
import { ROUTES } from '@/constants/routes';
import { useAuthSuccess } from '@/hooks/useAuth';
import { clearCheckoutAttempt, type FastrrCheckoutResult, type FastrrGuestClaimResult } from '@/hooks/useCheckout';
import { api } from '@/lib/api';
import { clearMetaCheckoutAttempt } from '@/lib/meta-ecommerce';
import { loadServerCart } from '@/lib/server-cart';
import { useAuthStore } from '@/store/authStore';
import { useCartStore } from '@/store/cartStore';
import type { ApiEnvelope } from '@/types/api.types';

interface FastrrCheckoutStatusProps { orderId?: string }

export function FastrrCheckoutStatus({ orderId }: FastrrCheckoutStatusProps): ReactNode {
  const router = useRouter();
  const user = useAuthStore(state => state.user);
  const initialized = useAuthStore(state => state.isInitialized);
  const onAuthSuccess = useAuthSuccess();
  const status = useQuery({
    queryKey: ['fastrr', 'order', user?.id, orderId],
    enabled: initialized && Boolean(user && orderId),
    queryFn: async () => (await api.get<ApiEnvelope<FastrrCheckoutResult>>('/fastrr/checkout/' + orderId)).data.data,
    refetchInterval: query => query.state.data?.state === 'pending' ? 5_000 : false
  });
  // Signed-out checkout: this browser holds a one-time claim. Once Fastrr confirms the order for the phone it
  // verified, the claim signs this browser in, so the shopper never enters a second code.
  const guest = useQuery({
    queryKey: ['fastrr', 'guest-claim', orderId],
    enabled: initialized && !user && Boolean(orderId),
    queryFn: async (): Promise<FastrrGuestClaimResult> => {
      const result = (await api.post<ApiEnvelope<FastrrGuestClaimResult>>('/fastrr/checkout/guest/' + orderId + '/claim')).data.data;
      if (result.signedIn && result.user && result.accessToken) await onAuthSuccess({ user: result.user, accessToken: result.accessToken });
      return result;
    },
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: query => query.state.data?.state === 'pending' ? 5_000 : false
  });
  const state = status.data?.state;
  const guestState = guest.data?.state;
  useEffect(() => {
    if (state === 'expired' || guestState === 'expired') clearCheckoutAttempt();
    if (guestState === 'confirmed') {
      clearCheckoutAttempt();
      clearMetaCheckoutAttempt();
    }
    // A held order is placed as far as the shopper knows: forget the attempt and show the emptied bag.
    if (state === 'review' || guestState === 'review') {
      clearCheckoutAttempt();
      clearMetaCheckoutAttempt();
      void loadServerCart().then(cart => useCartStore.getState().replaceFromServer(cart)).catch(() => undefined);
    }
    if (!orderId || state !== 'confirmed') return;
    clearCheckoutAttempt();
    clearMetaCheckoutAttempt();
    void loadServerCart().then(cart => useCartStore.getState().replaceFromServer(cart)).catch(() => undefined)
      .finally(() => router.replace(ROUTES.checkoutSuccess + '?order=' + encodeURIComponent(orderId)));
  }, [state, guestState, orderId, router]);
  const signIn = ROUTES.login + '?redirect=' + encodeURIComponent('/checkout/fastrr?order=' + (orderId ?? ''));
  const guestMessage = guest.isError || !orderId ? COPY.auth.prompts.checkout.title
    : guestState === 'confirmed' ? (guest.data?.signedIn ? COPY.checkout.fastrr.signingIn : COPY.checkout.fastrr.placedSignedOut)
    : guestState === 'review' ? COPY.checkout.fastrr.review
    : guestState === 'expired' ? COPY.checkout.fastrr.expired
    : COPY.checkout.fastrr.waiting;
  const message = !initialized ? COPY.auth.checkingSession : !user ? guestMessage
    : status.isError || !orderId ? COPY.checkout.statusUnavailable
    : state === 'review' ? COPY.checkout.fastrr.review
    : state === 'expired' ? COPY.checkout.fastrr.expired
    : COPY.checkout.fastrr.waiting;
  const guestNeedsSignIn = initialized && !user && (guest.isError || !orderId || (guestState === 'confirmed' && !guest.data?.signedIn));
  const expired = user ? state === 'expired' : guestState === 'expired';
  return <main className="mx-auto max-w-xl px-6 py-32 text-center">
    <h1 className="font-display text-3xl">{(state ?? guestState) === 'review' ? COPY.checkout.fastrr.received : COPY.checkout.pendingOrder}</h1>
    <p className="mt-4 text-text-secondary" aria-live="polite">{message}</p>
    {guestNeedsSignIn ? <Link href={signIn} className="mt-6 inline-flex text-accent-gold">{COPY.auth.signIn}</Link> : null}
    {expired ? <Link href={ROUTES.cart} className="mt-6 inline-flex text-accent-gold">{COPY.checkout.fastrr.returnToBag}</Link> : null}
    {user && state !== 'expired' ? <Link href={ROUTES.orders} className="mt-6 inline-flex text-accent-gold">{COPY.checkout.myOrders}</Link> : null}
  </main>;
}
