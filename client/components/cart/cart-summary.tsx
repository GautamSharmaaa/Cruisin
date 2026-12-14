// Governed by .rules v1.0
'use client';

import { LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { LoginRequiredModal } from '@/components/auth/login-required-modal';
import { useFastrrLoginConfig } from '@/components/auth/fastrr-sign-in';
import {compactAuthQuery} from '@/lib/auth-presentation';
import { useMobileAuthSheet } from '@/components/auth/mobile-auth-sheet-provider';
import { DeliveryPrice } from '@/components/cart/delivery-price';
import { COPY } from '@/constants/copy';
import { BAG_CHECKOUT_URL, ROUTES } from '@/constants/routes';
import { useCartRecommendations } from '@/hooks/useCartRecommendations';
import { useFastrrCheckout, useFastrrCheckoutConfig, useFastrrGuestCheckout } from '@/hooks/useCheckout';
import { combinedCartDiscount, recommendationBundleDiscount } from '@/lib/bundle-discount';
import { isCustomerVisibleProduct } from '@/lib/customer-state';
import { loadFastrr, setFastrrCoupon } from '@/lib/fastrr';
import { getOrCreateCheckoutEventId, trackCheckoutPaymentSelected, trackCheckoutStarted } from '@/lib/meta-ecommerce';
import { shippingQuote, type ShippingRateSettings } from '@/lib/shipping';
import { formatPrice } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';
import { useCartStore } from '@/store/cartStore';

export interface CartSummaryProps {
  subtotal: number;
  discount?: number;
  freeShipping?: boolean;
  shippingSettings?: ShippingRateSettings;
  onCheckout?: () => void;
  mobileStickyCheckout?: boolean;
}

export function CartSummary({ subtotal, discount = 0, freeShipping = false, shippingSettings, onCheckout, mobileStickyCheckout = false }: CartSummaryProps): ReactNode {
  const user = useAuthStore((state) => state.user);
  const isAuthInitialized = useAuthStore((state) => state.isInitialized);
  const { openMobileAuth } = useMobileAuthSheet();
  const shiprocketLogin = useFastrrLoginConfig();
  const [prompt, setPrompt] = useState(false);
  const cartItems = useCartStore((state) => state.items);
  const coupon = useCartStore((state) => state.coupon);
  const checkoutCode = useCartStore((state) => state.checkoutCode);
  const recommendations = useCartRecommendations(Array.from(new Set(cartItems.map((item) => item.product.id))), cartItems.length > 0);
  const discounts = combinedCartDiscount(cartItems, discount, subtotal, recommendationBundleDiscount(cartItems, recommendations.data));
  const discountedSubtotal = Math.max(0, subtotal - discounts.totalDiscount);
  const delivery = shippingQuote(discountedSubtotal, freeShipping, 'standard', shippingSettings);
  const total = discountedSubtotal + delivery.amount;
  const router = useRouter();
  const assisted = useAuthStore((state) => state.assistedUntil !== null);
  const fastrrConfig = useFastrrCheckoutConfig(user?.id, assisted, isAuthInitialized);
  const fastrr = useFastrrCheckout();
  const guestFastrr = useFastrrGuestCheckout();
  const [openingFastrr, setOpeningFastrr] = useState(false);
  const [fastrrError, setFastrrError] = useState('');
  const fastrrOpening = useRef(false);
  // Fastrr collects the address, so a signed-in shopper goes from the Bag straight into it.
  // The TESTSRC pilot cannot combine with a cart coupon; that case keeps the checkout page and its message.
  const inPlaceFastrr = Boolean(user) && !assisted && fastrrConfig.data?.enabled === true &&
    fastrrConfig.data.hosted === true && !(fastrrConfig.data.testDiscount === true && Boolean(coupon));
  // Signed out: Fastrr verifies the phone once and Cruisin signs this browser in after the order.
  const guestInPlaceFastrr = !user && isAuthInitialized && !assisted && fastrrConfig.data?.guest === true;

  useEffect(() => {
    if (inPlaceFastrr || guestInPlaceFastrr) loadFastrr().catch(() => undefined);
  }, [inPlaceFastrr, guestInPlaceFastrr]);

  useEffect(() => {
    if (user) setPrompt(false);
  }, [user]);

  const requestCheckoutAuthentication = (): void => {
    const mobile = window.matchMedia(compactAuthQuery).matches;
    if (!mobile) {
      if (shiprocketLogin.data?.enabled) {
        window.location.assign(ROUTES.login + '?redirect=' + encodeURIComponent(BAG_CHECKOUT_URL));
        return;
      }
      setPrompt(true);
      return;
    }

    // Radix keeps the cart drawer modal and its global pointer/scroll lock alive
    // for the 250 ms exit animation. Close it fully before mounting the next
    // mobile auth surface, otherwise the old drawer leaves it inert. The
    // desktop prompt belongs to this drawer subtree, so it must open before
    // the drawer is ever unmounted.
    onCheckout?.();
    window.setTimeout(() => {
      openMobileAuth({ next: BAG_CHECKOUT_URL });
    }, 300);
  };

  const openFastrr = async (nativeEvent: Event, guest = false): Promise<void> => {
    if (fastrrOpening.current) return;
    fastrrOpening.current = true;
    setOpeningFastrr(true);
    setFastrrError('');
    const items = useCartStore.getState().items.filter((item) => isCustomerVisibleProduct(item.product));
    const metaInput = { items, value: total };
    try {
      trackCheckoutStarted(metaInput);
      const start = guest ? guestFastrr : fastrr;
      const [sdk, result] = await Promise.all([loadFastrr(), start.mutateAsync({ metaEventId: getOrCreateCheckoutEventId(metaInput) })]);
      const status = new URL('/checkout/fastrr', window.location.origin);
      status.searchParams.set('order', result.orderId);
      if (!result.token) {
        // A checkout for this bag is already settled or under review: show its status instead of a second payment.
        onCheckout?.();
        router.push(status.pathname + status.search);
        return;
      }
      if (onCheckout) {
        // The drawer keeps the rest of the page inert until its exit animation ends.
        onCheckout();
        await new Promise((resolve) => window.setTimeout(resolve, 300));
      }
      setFastrrCoupon(useCartStore.getState().checkoutCode);
      sdk.addToCart(nativeEvent, result.token, { fallbackUrl: status.toString() });
      trackCheckoutPaymentSelected(metaInput, 'online');
    } catch (error) {
      setFastrrError(error instanceof Error && error.message ? error.message : COPY.checkout.fastrr.unavailable);
    } finally {
      fastrrOpening.current = false;
      setOpeningFastrr(false);
    }
  };

  const startCheckout = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!isAuthInitialized || openingFastrr) { event.preventDefault(); return; }
    if (!user) {
      event.preventDefault();
      if (guestInPlaceFastrr) void openFastrr(event.nativeEvent, true);
      else requestCheckoutAuthentication();
      return;
    }
    if (inPlaceFastrr) { event.preventDefault(); void openFastrr(event.nativeEvent); return; }
    const items = useCartStore.getState().items.filter((item) => isCustomerVisibleProduct(item.product));
    trackCheckoutStarted({ items, value: total });
    onCheckout?.();
  };

  const busy = !isAuthInitialized || openingFastrr;
  const checkout = <a href={BAG_CHECKOUT_URL} aria-disabled={busy} aria-busy={openingFastrr} className={'inline-flex h-14 w-full min-w-11 flex-col items-center justify-center gap-0.5 bg-accent-gold px-2 font-body text-[9px] font-semibold uppercase tracking-[0.1em] text-text-inverse shadow-gold transition duration-300 hover:brightness-110 active:scale-[0.98] md:h-11 md:flex-row md:text-xs md:tracking-[0.14em] ' + (busy ? 'cursor-wait opacity-80 ' : '') + (!isAuthInitialized ? 'pointer-events-none' : '')} onClick={startCheckout}>{openingFastrr ? <span className="inline-flex items-center gap-2"><LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />{COPY.cart.openingCheckout}</span> : <><span>{COPY.cart.checkout}</span><span className="font-mono text-sm tracking-normal md:hidden">{formatPrice(total)}</span></>}</a>;

  return (
    <div className="border-t border-border pt-6">
      <div className="space-y-4 text-sm text-text-secondary">
      <div className="flex justify-between"><span>{COPY.cart.subtotal}</span><span className="font-mono text-text-primary">{formatPrice(subtotal)}</span></div>
      {discounts.couponDiscount > 0 ? <div className="flex justify-between text-success"><span>Coupon{coupon ? ` (${coupon})` : ''}</span><span>-{formatPrice(discounts.couponDiscount)}</span></div> : null}
      {checkoutCode && !coupon ? <div className="flex justify-between gap-4 text-text-secondary"><span className="min-w-0 break-words">Code ({checkoutCode})</span><span className="text-right">{discounts.bundleDiscount > 0 ? 'Not combined with the bundle saving' : 'Applied at checkout'}</span></div> : null}
      {discounts.bundleDiscount > 0 ? <div className="flex justify-between text-success"><span>Complete the Fit saving</span><span>-{formatPrice(discounts.bundleDiscount)}</span></div> : null}
      <div className="flex items-center justify-between gap-4"><span>{COPY.cart.shipping}</span><DeliveryPrice quote={delivery} /></div>
      {delivery.promotionReason === 'promotion' ? <p className="text-right text-xs text-success">Limited-time complimentary delivery applied</p> : null}
      <div className="flex justify-between"><span>{COPY.cart.tax}</span><span>{COPY.cart.taxIncluded}</span></div>
      <div className="flex justify-between border-t border-border pt-5 font-mono text-xl text-accent-gold"><span className="font-body font-medium text-text-primary">{COPY.cart.total}</span><span>{formatPrice(total)}</span></div>
      </div>
      {mobileStickyCheckout ? <><div className="fixed inset-x-0 bottom-0 z-[130] grid grid-cols-2 gap-2 border-t border-border bg-background-primary/95 px-5 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 shadow-[0_-14px_36px_rgba(0,0,0,0.42)] backdrop-blur-xl md:hidden"><div className="grid h-14 place-items-center"><span className="brand-wordmark-script auth-wordmark-motion text-[36px] leading-none">Cruisin</span></div>{checkout}</div><div className="mt-5 hidden md:block">{checkout}</div></> : <div className="mt-5">{checkout}</div>}
      {fastrrError ? <p role="alert" className="mt-3 text-center text-xs text-danger">{fastrrError}</p> : null}
      <LoginRequiredModal open={prompt} onOpenChange={setPrompt} next={BAG_CHECKOUT_URL} action="checkout" />
    </div>
  );
}
