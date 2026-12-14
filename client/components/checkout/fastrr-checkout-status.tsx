'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { OrderConfirmingAnimation } from '@/components/checkout/order-confirming-animation';
import { COPY } from '@/constants/copy';
import { ROUTES } from '@/constants/routes';
import { useAuthSuccess } from '@/hooks/useAuth';
import { clearCheckoutAttempt, type FastrrCheckoutResult, type FastrrGuestClaimResult } from '@/hooks/useCheckout';
import { api } from '@/lib/api';
import { forgetGuestCheckout } from '@/lib/guest-checkout';
import { clearMetaCheckoutAttempt } from '@/lib/meta-ecommerce';
import { loadServerCart } from '@/lib/server-cart';
import { useAuthStore } from '@/store/authStore';
import { useCartStore } from '@/store/cartStore';
import type { ApiEnvelope } from '@/types/api.types';

interface FastrrCheckoutStatusProps { orderId?: string }

/** A checkout still unconfirmed after this long is ended, if nothing was paid. */
const giveUpAfterSeconds = 60;
/** Confirmation normally arrives sooner, so the way out stays hidden until it looks stuck. */
const offerCancelAfterSeconds = 5;
/** Long enough to see the celebration before moving to the receipt. */
const celebrateMs = 1_600;
/** Ask often at first, then ease off. */
const pollAfter = (answers: number): number => answers < 15 ? 2_000 : 5_000;

export function FastrrCheckoutStatus({ orderId }: FastrrCheckoutStatusProps): ReactNode {
  const router = useRouter();
  const user = useAuthStore(state => state.user);
  const initialized = useAuthStore(state => state.isInitialized);
  const onAuthSuccess = useAuthSuccess();
  const status = useQuery({
    queryKey: ['fastrr', 'order', user?.id, orderId],
    enabled: initialized && Boolean(user && orderId),
    queryFn: async () => (await api.get<ApiEnvelope<FastrrCheckoutResult>>('/fastrr/checkout/' + orderId)).data.data,
    refetchInterval: query => query.state.data?.state === 'pending' ? pollAfter(query.state.dataUpdateCount) : false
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
    refetchInterval: query => query.state.data?.state === 'pending' ? pollAfter(query.state.dataUpdateCount) : false
  });
  const state = status.data?.state;
  const guestState = guest.data?.state;
  const current = user ? state : guestState;
  const done = [state, guestState].some(value => value === 'confirmed' || value === 'review');
  const expired = current === 'expired';
  const waiting = current === 'pending';

  const cancel = useMutation({
    mutationFn: async () => (await api.post<ApiEnvelope<FastrrCheckoutResult>>('/fastrr/checkout/' + (user ? '' : 'guest/') + orderId + '/cancel')).data.data,
    onSuccess: result => {
      if (result.state === 'expired') {
        clearCheckoutAttempt();
        router.replace(ROUTES.cart);
        return;
      }
      void (user ? status.refetch() : guest.refetch());
    }
  });
  // Fastrr reports a payment on its way: keep waiting, with no countdown and nothing to cancel.
  const paying = cancel.data?.state === 'pending';

  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!waiting) return;
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500);
    return () => window.clearInterval(timer);
  }, [waiting]);
  const { mutate: giveUp, isIdle: notGivenUp } = cancel;
  useEffect(() => {
    if (waiting && seconds >= giveUpAfterSeconds && notGivenUp) giveUp();
  }, [waiting, seconds, notGivenUp, giveUp]);

  useEffect(() => {
    // This page has dealt with the order, so nothing elsewhere needs to sign anyone in for it.
    if (done || expired) forgetGuestCheckout();
  }, [done, expired]);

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
    let left = false;
    void Promise.all([
      loadServerCart().then(cart => useCartStore.getState().replaceFromServer(cart)).catch(() => undefined),
      new Promise(resolve => window.setTimeout(resolve, celebrateMs))
    ]).then(() => { if (!left) router.replace(ROUTES.checkoutSuccess + '?order=' + encodeURIComponent(orderId)); });
    return () => { left = true; };
  }, [state, guestState, orderId, router]);

  const signIn = ROUTES.login + '?redirect=' + encodeURIComponent('/checkout/fastrr?order=' + (orderId ?? ''));
  const unavailable = !orderId || (user ? status.isError : guest.isError);
  const review = state === 'review' || guestState === 'review';
  const title = review ? COPY.checkout.fastrr.received
    : done ? COPY.checkout.success
    : expired ? COPY.checkout.fastrr.endedTitle
    : unavailable ? COPY.checkout.pendingOrder
    : COPY.checkout.fastrr.confirmingTitle;
  const message = !initialized ? COPY.auth.checkingSession
    : review ? COPY.checkout.fastrr.review
    : !user ? (unavailable ? COPY.auth.prompts.checkout.title
      : guestState === 'confirmed' ? (guest.data?.signedIn ? COPY.checkout.fastrr.signingIn : COPY.checkout.fastrr.placedSignedOut)
      : expired ? COPY.checkout.fastrr.expired
      : paying ? COPY.checkout.fastrr.stillPaying
      : COPY.checkout.fastrr.confirmingBody)
    : unavailable ? COPY.checkout.statusUnavailable
    : done ? COPY.checkout.fastrr.redirecting
    : expired ? COPY.checkout.fastrr.expired
    : paying ? COPY.checkout.fastrr.stillPaying
    : COPY.checkout.fastrr.confirmingBody;
  const guestNeedsSignIn = initialized && !user && (unavailable || (guestState === 'confirmed' && !guest.data?.signedIn));
  const offerCancel = waiting && !paying && seconds >= offerCancelAfterSeconds;

  return <main className="mx-auto max-w-xl px-6 py-24 text-center">
    <OrderConfirmingAnimation phase={done ? 'done' : expired || unavailable ? 'idle' : 'working'} />
    <h1 key={title} className={'mt-8 font-display text-3xl' + (done ? ' order-pop' : '')}>{title}</h1>
    <p className="mt-4 text-text-secondary" aria-live="polite">{message}</p>
    {offerCancel ? <div className="mt-8">
      {cancel.isError ? <p role="alert" className="mb-3 text-sm text-danger">{COPY.checkout.fastrr.cancelFailed}</p>
        : seconds < giveUpAfterSeconds ? <p className="mb-3 text-xs text-text-muted">{COPY.checkout.fastrr.autoReturn.replace('{seconds}', String(giveUpAfterSeconds - seconds))}</p> : null}
      <button type="button" onClick={() => giveUp()} disabled={cancel.isPending} className="inline-flex min-h-11 items-center justify-center border border-border px-6 text-xs uppercase tracking-[0.12em] text-text-primary transition hover:border-border-strong disabled:cursor-wait disabled:opacity-60">
        {cancel.isPending ? COPY.checkout.fastrr.cancelling : COPY.checkout.fastrr.cancel}
      </button>
    </div> : null}
    {guestNeedsSignIn ? <Link href={signIn} className="mt-6 inline-flex text-accent-gold">{COPY.auth.signIn}</Link> : null}
    {expired ? <Link href={ROUTES.cart} className="mt-6 inline-flex text-accent-gold">{COPY.checkout.fastrr.returnToBag}</Link> : null}
    {user && !expired ? <Link href={ROUTES.orders} className="mt-6 block text-accent-gold">{COPY.checkout.myOrders}</Link> : null}
  </main>;
}
