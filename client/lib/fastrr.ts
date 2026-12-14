import { COPY } from '@/constants/copy';

interface FastrrSdk {
  addToCart(event: Event, token: string, options: { fallbackUrl: string }): void;
}
declare global {
  interface Window {
    HeadlessCheckout?: FastrrSdk;
    srCustomCheckoutCallBackFn?: (detail?: { event?: string }) => void;
  }
}

let loading: Promise<FastrrSdk> | undefined;

export function loadFastrr(): Promise<FastrrSdk> {
  if (window.HeadlessCheckout?.addToCart) return Promise.resolve(window.HeadlessCheckout);
  loading ??= new Promise<FastrrSdk>((resolve, reject) => {
    const origin = 'https://checkout-ui.shiprocket.com';
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = origin + '/assets/styles/shopify.css';
    const script = document.createElement('script');
    script.src = origin + '/assets/js/channels/shopify.js';
    const fail = (): void => {
      window.clearTimeout(timeout);
      script.remove();
      css.remove();
      reject(new Error(COPY.checkout.fastrr.unavailable));
    };
    const timeout = window.setTimeout(fail, 10_000);
    script.onerror = fail;
    script.onload = () => {
      window.clearTimeout(timeout);
      if (window.HeadlessCheckout?.addToCart) resolve(window.HeadlessCheckout);
      else fail();
    };
    document.head.append(css, script);
  }).catch((error: unknown) => { loading = undefined; throw error; });
  return loading;
}

const closedEvent = 'cruisin:fastrr-closed';

/** Fastrr calls one global when the shopper closes its window; every listener hears it. Returns a cleanup. */
export function onFastrrClose(handler: () => void): () => void {
  window.srCustomCheckoutCallBackFn = (detail) => { if (detail?.event === 'sr-headless-close') window.dispatchEvent(new Event(closedEvent)); };
  window.addEventListener(closedEvent, handler);
  return () => window.removeEventListener(closedEvent, handler);
}

/** Fastrr applies a dashboard coupon it finds in this cookie. No code removes an earlier one. */
export function setFastrrCoupon(code?: string): void {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `discount_code=${encodeURIComponent(code ?? '')}; path=/; max-age=${code ? 1800 : 0}; SameSite=Lax${secure}`;
}
