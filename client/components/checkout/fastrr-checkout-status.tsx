'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { COPY } from '@/constants/copy';
import { ROUTES } from '@/constants/routes';
import { clearCheckoutAttempt, type FastrrCheckoutResult } from '@/hooks/useCheckout';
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
  const status = useQuery({
    queryKey: ['fastrr', 'order', user?.id, orderId],
    enabled: initialized && Boolean(user && orderId),
    queryFn: async () => (await api.get<ApiEnvelope<FastrrCheckoutResult>>('/fastrr/checkout/' + orderId)).data.data,
    refetchInterval: query => query.state.data?.state === 'pending' ? 5_000 : false
  });
  const state = status.data?.state;
  useEffect(() => {
    if (state === 'expired') clearCheckoutAttempt();
    if (!orderId || state !== 'confirmed') return;
    clearCheckoutAttempt();
    clearMetaCheckoutAttempt();
    void loadServerCart().then(cart => useCartStore.getState().replaceFromServer(cart)).catch(() => undefined)
      .finally(() => router.replace(ROUTES.checkoutSuccess + '?order=' + encodeURIComponent(orderId)));
  }, [state, orderId, router]);
  const signIn = ROUTES.login + '?redirect=' + encodeURIComponent('/checkout/fastrr?order=' + (orderId ?? ''));
  const message = !initialized ? COPY.auth.checkingSession : !user ? COPY.auth.prompts.checkout.title
    : status.isError || !orderId ? COPY.checkout.statusUnavailable
    : state === 'review' ? COPY.checkout.fastrr.review
    : state === 'expired' ? COPY.checkout.fastrr.expired
    : COPY.checkout.fastrr.waiting;
  return <main className="mx-auto max-w-xl px-6 py-32 text-center">
    <h1 className="font-display text-3xl">{COPY.checkout.pendingOrder}</h1>
    <p className="mt-4 text-text-secondary" aria-live="polite">{message}</p>
    {initialized && !user ? <Link href={signIn} className="mt-6 inline-flex text-accent-gold">{COPY.auth.whatsapp.continue}</Link> : null}
    {user && state === 'expired' ? <Link href={ROUTES.cart} className="mt-6 inline-flex text-accent-gold">{COPY.checkout.fastrr.returnToBag}</Link> : null}
    {user && state !== 'expired' ? <Link href={ROUTES.orders} className="mt-6 inline-flex text-accent-gold">{COPY.checkout.myOrders}</Link> : null}
  </main>;
}
