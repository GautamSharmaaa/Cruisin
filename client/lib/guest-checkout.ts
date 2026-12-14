/** The signed-out checkout this browser last opened, so its shopper can be signed in once the order is placed. */
const key = 'cruisin-guest-checkout';
const lifetimeMs = 24 * 60 * 60_000;

export const rememberGuestCheckout = (orderId: string): void => {
  try { localStorage.setItem(key, JSON.stringify({ orderId, at: Date.now() })); } catch { /* storage may be unavailable */ }
};

export const forgetGuestCheckout = (): void => {
  try { localStorage.removeItem(key); } catch { /* storage may be unavailable */ }
};

export const rememberedGuestCheckout = (): string | undefined => {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null') as { orderId?: string; at?: number } | null;
    if (stored?.orderId && stored.at && Date.now() - stored.at < lifetimeMs) return stored.orderId;
    forgetGuestCheckout();
  } catch { /* unreadable storage means nothing to resume */ }
  return undefined;
};
