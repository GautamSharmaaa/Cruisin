import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ post: vi.fn(), delete: vi.fn() }));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('@/lib/server-cart', () => ({
  enqueueCartMutation: vi.fn(),
  flushCartMutations: vi.fn(async () => undefined),
  toAuthoritativeCartState: (cart: { items: unknown[]; version?: number; couponCode?: string }) =>
    ({ items: cart.items, version: cart.version ?? 0, coupon: cart.couponCode, couponDiscount: 0, freeShipping: false })
}));

const line = { product: { id: 'p1' }, variantId: 'v1', quantity: 1, price: 1999 };
let useCartStore: typeof import('@/store/cartStore').useCartStore;
let coupons: typeof import('./apply-coupon');

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  ({ useCartStore } = await import('@/store/cartStore'));
  coupons = await import('./apply-coupon');
});

beforeEach(() => {
  api.post.mockReset();
  api.delete.mockReset();
  useCartStore.setState({ items: [], coupon: undefined, checkoutCode: undefined, version: 2 });
});

const applyDashboardCode = async (): Promise<void> => {
  api.post.mockResolvedValue({ data: { data: { atCheckout: true, coupon: 'DASH10', discount: 0, freeShipping: false, version: 3, cart: { items: [line], version: 3 } } } });
  await coupons.applyCouponCode('dash10');
};

describe('a code only checkout can price', () => {
  it('stays in the bag without inventing a discount, and can be removed', async () => {
    await applyDashboardCode();
    expect(useCartStore.getState()).toMatchObject({ checkoutCode: 'DASH10', coupon: undefined, couponDiscount: 0, version: 3 });
    await coupons.removeCouponCode();
    expect(useCartStore.getState().checkoutCode).toBeUndefined();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('gives way to a Cruisin coupon and leaves with an emptied bag', async () => {
    await applyDashboardCode();
    useCartStore.getState().replaceFromServer({ items: [line], version: 4 } as never);
    expect(useCartStore.getState().checkoutCode).toBe('DASH10');
    useCartStore.getState().replaceFromServer({ items: [line], version: 5, couponCode: 'OURS10' } as never);
    expect(useCartStore.getState().checkoutCode).toBeUndefined();
    await applyDashboardCode();
    useCartStore.getState().replaceFromServer({ items: [], version: 6 } as never);
    expect(useCartStore.getState().checkoutCode).toBeUndefined();
  });

  it('is handed to Fastrr in its discount cookie, and cleared when removed', async () => {
    const written: string[] = [];
    vi.stubGlobal('window', { location: { protocol: 'https:' } });
    vi.stubGlobal('document', { set cookie(value: string) { written.push(value); } });
    const { setFastrrCoupon } = await import('./fastrr');
    setFastrrCoupon('DASH10');
    setFastrrCoupon(undefined);
    expect(written).toEqual([
      'discount_code=DASH10; path=/; max-age=1800; SameSite=Lax; Secure',
      'discount_code=; path=/; max-age=0; SameSite=Lax; Secure'
    ]);
  });
});
