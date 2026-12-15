import { createHash, randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProviderModel } from '../models/auth-provider.model.js';
import { CartModel } from '../models/cart.model.js';
import { CouponModel } from '../models/coupon.model.js';
import { CouponRedemptionModel } from '../models/coupon-redemption.model.js';
import { FastrrCatalogIdModel } from '../models/fastrr-catalog-id.model.js';
import { LogisticsJobModel } from '../models/logistics-job.model.js';
import { MetaConsentModel, MetaConversionModel } from '../models/meta-conversion.model.js';
import { OrderModel } from '../models/order.model.js';
import { ProductModel } from '../models/product.model.js';
import { SiteSettingsModel } from '../models/site-settings.model.js';
import { UserModel } from '../models/user.model.js';
import type { FastrrOrderDetails } from './fastrr-checkout-client.js';

const provider = vi.hoisted(() => ({ fetchOrder: vi.fn(), createSession: vi.fn() }));
vi.mock('./fastrr-checkout-client.js', async importOriginal => {
  const original = await importOriginal<typeof import('./fastrr-checkout-client.js')>();
  return { ...original, createFastrrCheckoutClient: () => provider };
});

Object.assign(process.env, {
  APP_ENV: 'development',
  RAZORPAY_KEY_ID: 'rzp_test_fastrr', RAZORPAY_KEY_SECRET: 'test',
  JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), SENDGRID_API_KEY: 'test',
  FASTRR_WEBHOOK_TOKEN: 'W'.repeat(43)
});

const providerAddress = { first_name: 'Guest', last_name: 'Buyer', phone: '9876500001', line1: 'Test street', city: 'New Delhi', state: 'Delhi', country: 'India', pincode: '110001' };
const sessions: string[] = [];
const phones: string[] = [];
const products: Types.ObjectId[] = [];
const variants: string[] = [];
let OrderService: typeof import('./order.service.js').OrderService;
let fastrrVerifiedPhone: typeof import('./fastrr-customer.service.js').fastrrVerifiedPhone;
let settings: typeof import('../config/env.js').env;
let original: Record<string, unknown>;

beforeAll(async () => {
  const { env } = await import('../config/env.js');
  settings = env;
  original = { ...env };
  ({ OrderService } = await import('./order.service.js'));
  ({ fastrrVerifiedPhone } = await import('./fastrr-customer.service.js'));
  await mongoose.connect(process.env.MONGODB_URI!);
  await Promise.all([OrderModel.init(), CartModel.init(), LogisticsJobModel.init(), ProductModel.init(), FastrrCatalogIdModel.init(), UserModel.init()]);
});

beforeEach(() => {
  provider.fetchOrder.mockReset();
  provider.createSession.mockReset();
  // Transport is mocked. Synthetic credentials are supplied after isolation validation.
  Object.assign(settings, {
    APP_ENV: 'production', FASTRR_CATALOG_ENABLED: true, FASTRR_CHECKOUT_ENABLED: true, FASTRR_CHECKOUT_ONLY: true,
    FASTRR_GUEST_CHECKOUT_ENABLED: true, FASTRR_SHIPMENT_OWNER: 'cruisin', CLIENT_URL: 'https://cruisin.example',
    FASTRR_API_KEY: 'test', FASTRR_API_SECRET: 'test', FASTRR_TESTSRC_ENABLED: false
  });
  vi.spyOn(SiteSettingsModel, 'findOne').mockReturnValue({ select: () => ({ lean: async () => ({ standardShippingRate: 0 }) }) } as never);
});

afterAll(async () => {
  Object.assign(settings, original);
  vi.restoreAllMocks();
  if (mongoose.connection.readyState !== 1) return;
  const users = await UserModel.find({ phone: { $in: phones } }).select('_id').lean();
  const userIds = users.map(user => user._id);
  const orders = await OrderModel.find({ fastrrGuestSessionId: { $in: sessions } }).select('_id').lean();
  const orderIds = orders.map(order => String(order._id));
  await Promise.all([
    OrderModel.deleteMany({ fastrrGuestSessionId: { $in: sessions } }),
    CartModel.deleteMany({ $or: [{ sessionId: { $in: sessions } }, { user: { $in: userIds } }] }),
    UserModel.deleteMany({ _id: { $in: userIds } }),
    AuthProviderModel.deleteMany({ providerPhone: { $in: phones } }),
    ProductModel.deleteMany({ _id: { $in: products } }),
    FastrrCatalogIdModel.deleteMany({ _id: { $in: variants.map(variant => 'variant:' + variant) } }),
    LogisticsJobModel.deleteMany({ dedupeKey: { $in: orderIds.map(id => 'order-created:' + id) } })
  ]);
  await mongoose.disconnect();
});

async function guestBag(couponCode?: string) {
  const sessionId = 'guest-' + new Types.ObjectId().toString();
  sessions.push(sessionId);
  const variant = new Types.ObjectId();
  const product = await ProductModel.create({
    title: 'Guest checkout product', slug: 'guest-checkout-' + variant,
    description: 'Test', richDescription: 'Test', category: new Types.ObjectId(), basePrice: 1999,
    variants: [{ _id: variant, sku: 'GUEST-' + variant, size: 'M', color: 'Black', colorHex: '#000000', price: 1999, stock: 5 }]
  });
  products.push(product._id);
  variants.push(String(variant));
  await CartModel.create({ sessionId, version: 2, couponCode, expiresAt: new Date(Date.now() + 60_000), items: [{ product: product._id, variant, price: 1999, quantity: 1 }] });
  const fastrrOrderId = new Types.ObjectId().toString();
  provider.createSession.mockResolvedValue({ token: 'guest-token', expires_at: new Date(Date.now() + 600_000).toISOString(), data: { order_id: fastrrOrderId } });
  return { sessionId, fastrrOrderId };
}

const codDetails = (fastrrOrderId: string, phone: string, variantId: string): FastrrOrderDetails => ({
  order_id: fastrrOrderId, status: 'SUCCESS', payment_type: 'CASH_ON_DELIVERY', payment_status: 'Pending',
  shipping_plan: 'Standard', shipping_charges: 0, cod_charges: 0, subtotal_price: 1999, total_discount: 0,
  total_amount_payable: 1999, phone, cart_data: { items: [{ variant_id: variantId, quantity: 1 }] },
  shipping_address: { ...providerAddress, phone }, billing_address: { ...providerAddress, phone }, payments: []
});

async function placeGuestOrder(phone: string) {
  const { sessionId, fastrrOrderId } = await guestBag();
  const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'guest-' + sessionId, expectedCartVersion: 2 });
  const order = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
  await OrderService.finalizeFastrr(started.orderId, codDetails(fastrrOrderId, phone, String(order?.fastrrVariantIds?.[0])));
  return { sessionId, started };
}

describe('signed-out Fastrr checkout', () => {
  it('reads the phone Fastrr verified', () => {
    expect(fastrrVerifiedPhone('9876543210')).toBe('+919876543210');
    expect(fastrrVerifiedPhone('+91 98765 43210')).toBe('+919876543210');
    expect(fastrrVerifiedPhone('919876543210')).toBe('+919876543210');
    expect(fastrrVerifiedPhone('12345')).toBeUndefined();
    expect(fastrrVerifiedPhone(undefined)).toBeUndefined();
  });

  it('opens Fastrr for a guest bag, keeps it to that browser and signs it in once after the order', async () => {
    const phone = '9876500001';
    phones.push('+91' + phone);
    const { sessionId, fastrrOrderId } = await guestBag();
    const input = { idempotencyKey: 'guest-attempt-' + sessionId, expectedCartVersion: 2 };
    await expect(OrderService.startFastrrGuest(sessionId, undefined, { ...input, couponCode: 'NOSUCHCODE' })).rejects.toMatchObject({ statusCode: 409 });

    const started = await OrderService.startFastrrGuest(sessionId, undefined, input);
    expect(started).toMatchObject({ state: 'pending', token: 'guest-token', claim: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    const claim = started.claim!;
    const stored = await OrderModel.findById(started.orderId).select('+fastrrGuestClaimHash +fastrrGuestSessionId +fastrrVariantIds').lean();
    expect(stored?.user).toBeUndefined();
    expect(stored?.fastrrGuestSessionId).toBe(sessionId);
    expect(stored?.fastrrGuestClaimHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored?.fastrrGuestClaimHash).not.toContain(claim);

    // The same browser reopens its checkout; another browser with the same bag ID cannot.
    await expect(OrderService.startFastrrGuest(sessionId, claim, input)).resolves.toMatchObject({ orderId: started.orderId, token: 'guest-token' });
    await expect(OrderService.startFastrrGuest(sessionId, claim, { ...input, idempotencyKey: 'second-' + sessionId })).resolves.toMatchObject({ orderId: started.orderId });
    await expect(OrderService.startFastrrGuest(sessionId, undefined, input)).rejects.toMatchObject({ statusCode: 409 });
    await expect(OrderService.startFastrrGuest(sessionId, 'x'.repeat(43), { ...input, idempotencyKey: 'other-' + sessionId })).rejects.toMatchObject({ statusCode: 409 });
    expect(provider.createSession).toHaveBeenCalledTimes(1);

    await expect(OrderService.claimFastrrGuest(started.orderId, claim)).resolves.toEqual({ orderId: started.orderId, state: 'pending' });
    await OrderService.finalizeFastrr(started.orderId, codDetails(fastrrOrderId, phone, String(stored?.fastrrVariantIds?.[0])));

    const customer = await UserModel.findOne({ phone: '+91' + phone }).lean();
    expect(customer).toMatchObject({ role: 'customer', status: 'active', phoneVerifiedAt: expect.any(Date) });
    const order = await OrderModel.findById(started.orderId).lean();
    expect(order).toMatchObject({ orderStatus: 'placed', paymentStatus: 'cod_pending', user: customer?._id });
    expect(await CartModel.exists({ sessionId })).toBeNull();

    await expect(OrderService.claimFastrrGuest(started.orderId, 'y'.repeat(43))).rejects.toMatchObject({ statusCode: 404 });
    await expect(OrderService.claimFastrrGuest(started.orderId, claim)).resolves.toEqual({
      orderId: started.orderId, state: 'confirmed', customerId: String(customer?._id)
    });
    // The claim signs a browser in once.
    await expect(OrderService.claimFastrrGuest(started.orderId, claim)).resolves.toEqual({ orderId: started.orderId, state: 'confirmed' });
  });

  it('links a signed-out order to the existing customer who owns the verified phone', async () => {
    const phone = '9876500002';
    phones.push('+91' + phone);
    const existing = await UserModel.create({
      name: 'Existing Customer', email: 'existing-' + phone + '@example.test', phone: '+91' + phone,
      phoneVerifiedAt: new Date(), isVerified: true, status: 'active', passwordHash: 'x'.repeat(60)
    });
    const { started } = await placeGuestOrder(phone);
    expect(await OrderModel.findById(started.orderId).lean()).toMatchObject({ user: existing._id, orderStatus: 'placed' });
    await expect(OrderService.claimFastrrGuest(started.orderId, started.claim!)).resolves.toMatchObject({ customerId: String(existing._id) });
  });

  it('reports a consented signed-out order to Meta as a Purchase with hashed customer keys', async () => {
    const phone = '9876500009';
    phones.push('+91' + phone);
    const pixelId = '100000000000009';
    const consentRef = createHash('sha256').update(pixelId + ':' + randomUUID()).digest('hex');
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    Object.assign(settings, { META_PIXEL_ID: pixelId, META_CAPI_ENABLED: true });
    await MetaConsentModel.create({ _id: consentRef, pixelId, version: 1, grantedAt: new Date(), source: 'shopper', expiresAt: new Date(Date.now() + 86_400_000) });
    try {
      const { sessionId, fastrrOrderId } = await guestBag();
      const metaAttribution = {
        pixelId, consentRef, expiresAt: new Date(Date.now() + 86_400_000), clientUserAgent: 'Guest browser', clientIp: '203.0.113.7',
        fbp: 'fb.1.1762902353000.1234567890', fbc: 'fb.1.1762902353000.ad-click'
      };
      const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'meta-' + sessionId, expectedCartVersion: 2, metaAttribution });
      const pending = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
      expect(pending?.metaPurchase).toBeUndefined();
      await OrderService.finalizeFastrr(started.orderId, {
        ...codDetails(fastrrOrderId, phone, String(pending?.fastrrVariantIds?.[0])), email: ' Guest.Buyer@Example.com '
      });

      const placed = await OrderModel.findById(started.orderId).select('+metaAttribution +metaPurchasePending').lean();
      expect(placed).toMatchObject({ orderStatus: 'placed', paymentStatus: 'cod_pending', metaPurchasePending: true,
        metaPurchase: { eventId: 'purchase:' + started.orderId, pixelId } });
      expect(placed?.metaAttribution?.emailHash).toBe(hash('guest.buyer@example.com'));

      const { collectMetaPurchases } = await import('./meta-conversion.service.js');
      expect(await collectMetaPurchases(pixelId)).toBe(1);
      const queued = await MetaConversionModel.findOne({ pixelId, orderId: started.orderId }).lean();
      expect(queued?.event).toMatchObject({
        event_name: 'Purchase', event_id: 'purchase:' + started.orderId,
        user_data: {
          client_user_agent: 'Guest browser', client_ip_address: '203.0.113.7', fbp: metaAttribution.fbp, fbc: metaAttribution.fbc,
          em: [hash('guest.buyer@example.com')], ph: [hash('91' + phone)], fn: [hash('guest')], ln: [hash('buyer')],
          ct: [hash('newdelhi')], st: [hash('delhi')], zp: [hash('110001')], country: [hash('in')],
          external_id: [hash(String(placed?.user)), hash('browser:' + consentRef)]
        },
        custom_data: { currency: 'INR', value: 1999, order_id: started.orderId }
      });
      // Nothing readable leaves the server, and the email hash goes with the rest of the attribution.
      expect(JSON.stringify(queued?.event)).not.toMatch(/guest\.buyer|9876500009|New Delhi|Test street/i);
      const cleared = await OrderModel.findById(started.orderId).select('+metaAttribution +metaPurchasePending').lean();
      expect(cleared?.metaAttribution).toBeUndefined();
      expect(cleared?.metaPurchasePending).toBeUndefined();
    } finally {
      Object.assign(settings, { META_PIXEL_ID: original.META_PIXEL_ID, META_CAPI_ENABLED: original.META_CAPI_ENABLED });
      await Promise.all([MetaConsentModel.deleteMany({ pixelId }), MetaConversionModel.deleteMany({ pixelId })]);
    }
  });

  it('ships an order whose phone belongs to staff without linking or signing in that account', async () => {
    const phone = '9876500003';
    phones.push('+91' + phone);
    const staff = await UserModel.create({
      name: 'Staff', email: 'staff-' + phone + '@example.test', phone: '+91' + phone, role: 'admin',
      phoneVerifiedAt: new Date(), isVerified: true, status: 'active', passwordHash: 'x'.repeat(60)
    });
    const { started } = await placeGuestOrder(phone);
    const order = await OrderModel.findById(started.orderId).lean();
    expect(order).toMatchObject({ orderStatus: 'placed' });
    expect(order?.user).toBeUndefined();
    expect(String(order?.user)).not.toBe(String(staff._id));
    await expect(OrderService.claimFastrrGuest(started.orderId, started.claim!)).resolves.toEqual({ orderId: started.orderId, state: 'confirmed' });
  });

  // Fastrr reports another item price, so what it would collect cannot be trusted.
  async function placeHeldOrder(phone: string) {
    const { sessionId, fastrrOrderId } = await guestBag();
    const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'held-' + sessionId, expectedCartVersion: 2 });
    const order = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
    const matching = codDetails(fastrrOrderId, phone, String(order?.fastrrVariantIds?.[0]));
    await OrderService.finalizeFastrr(started.orderId, { ...matching, subtotal_price: 999, total_amount_payable: 999 });
    const stock = async () => (await ProductModel.findById(order?.items[0]?.product).lean())?.variants[0]?.stock;
    return { sessionId, started, matching, stock };
  }

  it('holds an order whose Fastrr prices differ, still signs the shopper in, and lets staff cancel it', async () => {
    const phone = '9876500004';
    phones.push('+91' + phone);
    const { sessionId, started, stock } = await placeHeldOrder(phone);
    const customer = await UserModel.findOne({ phone: '+91' + phone }).lean();
    expect(await OrderModel.findById(started.orderId).lean()).toMatchObject({
      user: customer?._id, fastrrReview: true, orderStatus: 'pending', paymentStatus: 'pending', stockReserved: true, total: 1999,
      paymentMode: 'cod', shippingAddress: { fullName: 'Guest Buyer', phone, city: 'New Delhi' }
    });
    const notes = (await OrderModel.findById(started.orderId).lean())?.timeline.map(entry => entry.note).join(' | ');
    expect(notes).toContain('Fastrr total ₹999, discount ₹0; reserved total ₹1999');
    // The shopper sees an ordinary pending order with nothing about how it was checked.
    const shown = await OrderService.byId(started.orderId, { userId: String(customer?._id), role: 'customer' });
    expect(JSON.stringify(shown)).not.toMatch(/fastrr review|reserved total|logistics_error|fastrrReview/i);
    expect(shown).toMatchObject({ orderStatus: 'pending', fulfillmentStatus: 'unfulfilled', timeline: [{ status: 'pending', note: 'Order received' }] });
    expect(await OrderService.list(String(customer?._id))).toHaveLength(1);
    // It does not stop them from checking out again, and their bag is empty like after any order.
    expect(await CartModel.exists({ sessionId })).toBeNull();
    await expect(OrderService.claimFastrrGuest(started.orderId, started.claim!)).resolves.toEqual({
      orderId: started.orderId, state: 'review', customerId: String(customer?._id)
    });

    await expect(OrderService.updateStatus(started.orderId, { status: 'confirmed' })).rejects.toMatchObject({ statusCode: 409 });
    expect(await stock()).toBe(4);
    await OrderService.updateStatus(started.orderId, { status: 'cancelled' });
    expect(await OrderModel.findById(started.orderId).lean()).toMatchObject({ orderStatus: 'cancelled', paymentStatus: 'cancelled', stockReserved: false });
    expect(await stock()).toBe(5);
    await expect(OrderService.fastrrOrderStatus(String(customer?._id), started.orderId)).resolves.toMatchObject({ state: 'expired' });
  });

  it('confirms a held order on re-check once Fastrr reports the reserved totals', async () => {
    const phone = '9876500005';
    phones.push('+91' + phone);
    const { sessionId, started, matching } = await placeHeldOrder(phone);
    await OrderService.recheckFastrr(started.orderId, String(new Types.ObjectId()));
    await OrderService.finalizeFastrr(started.orderId, matching);
    expect(await OrderModel.findById(started.orderId).lean()).toMatchObject({ orderStatus: 'placed', paymentStatus: 'cod_pending' });
    expect(await CartModel.exists({ sessionId })).toBeNull();
  });

  it('confirms an order whose coupon was applied inside Fastrr, at the amount Fastrr will collect', async () => {
    const phone = '9876500006';
    phones.push('+91' + phone);
    const { sessionId, fastrrOrderId } = await guestBag();
    const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'fc-' + sessionId, expectedCartVersion: 2 });
    const reserved = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
    await OrderService.finalizeFastrr(started.orderId, {
      ...codDetails(fastrrOrderId, phone, String(reserved?.fastrrVariantIds?.[0])),
      total_discount: 1979.01, total_amount_payable: 19.99, coupon_codes: ['FASTRR99']
    });
    const order = await OrderModel.findById(started.orderId).lean();
    expect(order).toMatchObject({
      orderStatus: 'placed', paymentStatus: 'cod_pending', paymentMode: 'cod', discount: 1979.01, couponDiscount: 1979.01,
      couponCode: 'FASTRR99', total: 19.99, amountDue: 19.99
    });
    expect(order?.fastrrReview).toBeFalsy();
    const shown = await OrderService.byId(started.orderId, { userId: String(order?.user), role: 'customer' });
    expect(JSON.stringify((shown as { timeline: unknown }).timeline)).not.toMatch(/fastrr/i);
  });

  it('takes a signed-out cart coupon into checkout and counts it for that customer', async () => {
    const phone = '9876500007';
    phones.push('+91' + phone);
    const code = 'GUEST' + new Types.ObjectId().toString().slice(-6).toUpperCase();
    const coupon = await CouponModel.create({ code, type: 'percentage', value: 10, validFrom: new Date(Date.now() - 60_000), validUntil: new Date(Date.now() + 600_000) });
    try {
      const { sessionId, fastrrOrderId } = await guestBag(code);
      const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'cc-' + sessionId, expectedCartVersion: 2 });
      expect(provider.createSession).toHaveBeenCalledWith(expect.objectContaining({ discount: { amount: 199.9, couponCode: code } }));
      const reserved = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
      await OrderService.finalizeFastrr(started.orderId, {
        ...codDetails(fastrrOrderId, phone, String(reserved?.fastrrVariantIds?.[0])),
        total_discount: 199.9, total_amount_payable: 1799.1, coupon_codes: [code]
      });
      const order = await OrderModel.findById(started.orderId).lean();
      expect(order).toMatchObject({ orderStatus: 'placed', discount: 199.9, couponCode: code, total: 1799.1 });
      expect(await CouponRedemptionModel.findOne({ order: order?._id }).lean()).toMatchObject({ status: 'confirmed', customer: order?.user });
      expect((await CouponModel.findById(coupon._id).lean())?.usedCount).toBe(1);
    } finally {
      await Promise.all([CouponModel.deleteOne({ _id: coupon._id }), CouponRedemptionModel.deleteMany({ coupon: coupon._id })]);
    }
  });

  it('holds a signed-out order that reuses a one-per-customer code, until staff accept it', async () => {
    const phone = '9876500012';
    phones.push('+91' + phone);
    const code = 'ONCE' + new Types.ObjectId().toString().slice(-6).toUpperCase();
    const coupon = await CouponModel.create({ code, type: 'percentage', value: 10, validFrom: new Date(Date.now() - 60_000), validUntil: new Date(Date.now() + 600_000) });
    const order = async () => {
      const { sessionId, fastrrOrderId } = await guestBag(code);
      const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'once-' + sessionId, expectedCartVersion: 2 });
      const reserved = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
      const details = {
        ...codDetails(fastrrOrderId, phone, String(reserved?.fastrrVariantIds?.[0])),
        total_discount: 199.9, total_amount_payable: 1799.1, coupon_codes: [code]
      };
      await OrderService.finalizeFastrr(started.orderId, details);
      return { orderId: started.orderId, details };
    };
    try {
      const first = await order();
      expect(await OrderModel.findById(first.orderId).lean()).toMatchObject({ orderStatus: 'placed' });

      const second = await order();
      const held = await OrderModel.findById(second.orderId).lean();
      expect(held).toMatchObject({ orderStatus: 'pending', paymentStatus: 'pending', fastrrReview: true, stockReserved: true, couponCode: code, total: 1799.1, user: expect.anything() });
      expect(held?.shippingAddress?.phone).toBe(phone);
      expect(held?.timeline.at(-1)?.note).toContain('already used by this customer');
      expect(await CouponRedemptionModel.countDocuments({ order: second.orderId })).toBe(0);
      expect(await LogisticsJobModel.countDocuments({ dedupeKey: 'order-created:' + second.orderId })).toBe(0);
      expect((await CouponModel.findById(coupon._id).lean())?.usedCount).toBe(1);

      // A later report from Fastrr leaves it held; only staff re-checking it accepts the order.
      await OrderService.finalizeFastrr(second.orderId, second.details);
      expect(await OrderModel.findById(second.orderId).lean()).toMatchObject({ orderStatus: 'pending', fastrrReview: true });
      await OrderService.recheckFastrr(second.orderId, 'staff');
      await OrderService.finalizeFastrr(second.orderId, second.details);
      expect(await OrderModel.findById(second.orderId).lean()).toMatchObject({ orderStatus: 'placed', paymentStatus: 'cod_pending' });
    } finally {
      await Promise.all([CouponModel.deleteOne({ _id: coupon._id }), CouponRedemptionModel.deleteMany({ coupon: coupon._id })]);
    }
  });

  it('holds a reused code even when the order cannot be linked to the phone’s deleted account', async () => {
    const phone = '9876500013';
    phones.push('+91' + phone);
    const code = 'GONE' + new Types.ObjectId().toString().slice(-6).toUpperCase();
    const coupon = await CouponModel.create({ code, type: 'percentage', value: 10, validFrom: new Date(Date.now() - 60_000), validUntil: new Date(Date.now() + 600_000) });
    const former = await UserModel.create({ name: 'Former', email: 'former-' + code + '@cruisin.local', passwordHash: 'x', phone: '+91' + phone, isActive: false, status: 'deleted', deletedAt: new Date() });
    await OrderModel.collection.insertOne({ user: former._id, couponCode: code, orderStatus: 'delivered', paymentStatus: 'paid', orderNumber: 'CR-' + code, checkoutIdempotencyKey: 'old-' + code });
    try {
      const { sessionId, fastrrOrderId } = await guestBag(code);
      const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'gone-' + sessionId, expectedCartVersion: 2 });
      const reserved = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
      await OrderService.finalizeFastrr(started.orderId, {
        ...codDetails(fastrrOrderId, phone, String(reserved?.fastrrVariantIds?.[0])),
        total_discount: 199.9, total_amount_payable: 1799.1, coupon_codes: [code]
      });
      const held = await OrderModel.findById(started.orderId).lean();
      expect(held).toMatchObject({ orderStatus: 'pending', fastrrReview: true });
      expect(held?.user).toBeUndefined();
    } finally {
      await Promise.all([CouponModel.deleteOne({ _id: coupon._id }), OrderModel.collection.deleteMany({ couponCode: code, user: former._id })]);
    }
  });

  it('keeps a code made only in the checkout dashboard for checkout to apply', async () => {
    const { CartService } = await import('./cart.service.js');
    const phone = '9876500009';
    phones.push('+91' + phone);
    const suffix = new Types.ObjectId().toString().slice(-6).toUpperCase();
    const known = await CouponModel.create({ code: 'OURS' + suffix, type: 'percentage', value: 10, validFrom: new Date(Date.now() - 60_000), validUntil: new Date(Date.now() + 600_000) });
    const off = await CouponModel.create({ code: 'OFF' + suffix, type: 'percentage', value: 10, isActive: false, validFrom: new Date(Date.now() - 60_000), validUntil: new Date(Date.now() + 600_000) });
    try {
      const { sessionId, fastrrOrderId } = await guestBag(known.code);
      await expect(CartService.applyCoupon(undefined, sessionId, off.code, 2)).rejects.toMatchObject({ statusCode: 400 });
      await expect(CartService.applyCoupon(undefined, sessionId, 'testsrc', 2)).rejects.toMatchObject({ statusCode: 400 });
      settings.FASTRR_CHECKOUT_ONLY = false;
      await expect(CartService.applyCoupon(undefined, sessionId, 'DASH' + suffix, 2)).rejects.toMatchObject({ statusCode: 400 });
      settings.FASTRR_CHECKOUT_ONLY = true;

      expect(await CartService.applyCoupon(undefined, sessionId, 'dash' + suffix, 2))
        .toMatchObject({ atCheckout: true, coupon: 'DASH' + suffix, discount: 0, version: 3 });
      expect((await CartModel.findOne({ sessionId }).lean())?.couponCode).toBeUndefined();

      // No discount of ours goes with it, so checkout is free to apply its own code.
      const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'dash-' + sessionId, expectedCartVersion: 3 });
      expect(provider.createSession.mock.calls.at(-1)?.[0]).toMatchObject({ discount: undefined });
      const reserved = await OrderModel.findById(started.orderId).select('+fastrrVariantIds').lean();
      await OrderService.finalizeFastrr(started.orderId, {
        ...codDetails(fastrrOrderId, phone, String(reserved?.fastrrVariantIds?.[0])),
        total_discount: 199.9, total_amount_payable: 1799.1, coupon_codes: ['DASH' + suffix]
      });
      expect(await OrderModel.findById(started.orderId).lean()).toMatchObject({ orderStatus: 'placed', discount: 199.9, couponCode: 'DASH' + suffix, total: 1799.1 });
    } finally {
      await CouponModel.deleteMany({ _id: { $in: [known._id, off._id] } });
    }
  });

  // An unpaid checkout as Fastrr's order-details API describes one.
  const unpaid = (fastrrOrderId: string): FastrrOrderDetails => ({ order_id: fastrrOrderId, status: 'INITIATED', payment_status: null, payments: null });
  const nextSession = () => {
    const fastrrOrderId = new Types.ObjectId().toString();
    provider.createSession.mockResolvedValue({ token: 'next-token', expires_at: new Date(Date.now() + 600_000).toISOString(), data: { order_id: fastrrOrderId } });
    return fastrrOrderId;
  };
  const closedCheckoutThenChangedBag = async () => {
    const { sessionId, fastrrOrderId } = await guestBag();
    const first = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'one-' + sessionId, expectedCartVersion: 2 });
    await CartModel.updateOne({ sessionId }, { $inc: { version: 1 } });
    nextSession();
    const again = () => OrderService.startFastrrGuest(sessionId, first.claim, { idempotencyKey: 'two-' + sessionId, expectedCartVersion: 3 });
    return { first, fastrrOrderId, again };
  };

  it('does not trap a shopper who closed checkout and then changed the bag', async () => {
    const { first, fastrrOrderId, again } = await closedCheckoutThenChangedBag();
    provider.fetchOrder.mockResolvedValue(unpaid(fastrrOrderId));

    const second = await again();
    expect(second).toMatchObject({ state: 'pending', token: 'next-token' });
    expect(second.orderId).not.toBe(first.orderId);
    expect(await OrderModel.findById(first.orderId).lean()).toMatchObject({ orderStatus: 'cancelled', stockReserved: false });
    const held = await OrderModel.findById(second.orderId).lean();
    expect((await ProductModel.findById(held?.items[0]?.product).lean())?.variants[0]?.stock).toBe(4);

    // The closed window could still take a payment, so the old checkout stays watched until it expires.
    await OrderModel.updateOne({ _id: first.orderId }, { $set: { fastrrNextSyncAt: new Date(0) } });
    await OrderService.processFastrrCheckout();
    expect((await OrderModel.findById(first.orderId).select('+fastrrNextSyncAt').lean())?.fastrrNextSyncAt?.getTime()).toBeGreaterThan(Date.now() + 60_000);
    provider.fetchOrder.mockResolvedValue({ ...unpaid(fastrrOrderId), status: 'SUCCESS', payment_status: 'Success' });
    await OrderModel.updateOne({ _id: first.orderId }, { $set: { fastrrNextSyncAt: new Date(0) } });
    await OrderService.processFastrrCheckout();
    expect(await OrderModel.findById(first.orderId).lean()).toMatchObject({ fastrrReview: true });
  });

  it('starts again after a payment that failed, but not while one may still be going through', async () => {
    const pending = await closedCheckoutThenChangedBag();
    provider.fetchOrder.mockResolvedValue({ ...unpaid(pending.fastrrOrderId), payment_status: 'Pending', payments: [{ payment_status: 'Pending' }] });
    const kept = await pending.again();
    expect(kept).toMatchObject({ orderId: pending.first.orderId, state: 'pending' });
    expect(kept.token).toBeUndefined();
    expect(await OrderModel.findById(pending.first.orderId).lean()).toMatchObject({ orderStatus: 'pending', stockReserved: true });

    const failed = await closedCheckoutThenChangedBag();
    provider.fetchOrder.mockResolvedValue({ ...unpaid(failed.fastrrOrderId), status: 'FAILED', payment_status: 'Failed', payments: [{ payment_status: 'Failed' }] });
    expect(await failed.again()).toMatchObject({ state: 'pending', token: 'next-token' });
  });

  it('lets the shopper cancel an unpaid checkout, but not one Fastrr says is paid or in progress', async () => {
    const open = async () => {
      const { sessionId, fastrrOrderId } = await guestBag();
      const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'c-' + sessionId, expectedCartVersion: 2 });
      return { fastrrOrderId, orderId: started.orderId, claim: started.claim! };
    };
    const unpaidOne = await open();
    provider.fetchOrder.mockResolvedValue(unpaid(unpaidOne.fastrrOrderId));
    await expect(OrderService.cancelFastrrCheckout({ claim: 'x'.repeat(43) }, unpaidOne.orderId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(OrderService.cancelFastrrCheckout({ userId: new Types.ObjectId().toString() }, unpaidOne.orderId)).rejects.toMatchObject({ statusCode: 404 });
    expect(await OrderService.cancelFastrrCheckout({ claim: unpaidOne.claim }, unpaidOne.orderId)).toMatchObject({ state: 'expired' });
    expect(await OrderModel.findById(unpaidOne.orderId).lean()).toMatchObject({ orderStatus: 'cancelled', stockReserved: false });

    const paying = await open();
    provider.fetchOrder.mockResolvedValue({ ...unpaid(paying.fastrrOrderId), payment_status: 'Pending', payments: [{ payment_status: 'Pending' }] });
    expect(await OrderService.cancelFastrrCheckout({ claim: paying.claim }, paying.orderId)).toMatchObject({ state: 'pending' });
    expect(await OrderModel.findById(paying.orderId).lean()).toMatchObject({ orderStatus: 'pending', stockReserved: true });

    const paid = await open();
    const phone = '9876500011';
    phones.push('+91' + phone);
    const reserved = await OrderModel.findById(paid.orderId).select('+fastrrVariantIds').lean();
    provider.fetchOrder.mockResolvedValue(codDetails(paid.fastrrOrderId, phone, String(reserved?.fastrrVariantIds?.[0])));
    expect(await OrderService.cancelFastrrCheckout({ claim: paid.claim }, paid.orderId)).toMatchObject({ state: 'confirmed' });
    expect(await OrderModel.findById(paid.orderId).lean()).toMatchObject({ orderStatus: 'placed', stockReserved: true });
  });

  it('keeps a checkout that was opened but never completed out of the order lists', async () => {
    const userId = new Types.ObjectId();
    const { sessionId } = await guestBag();
    const started = await OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'never-' + sessionId, expectedCartVersion: 2 });
    await OrderModel.updateOne({ _id: started.orderId }, { $set: { user: userId } });
    expect(await OrderService.list(String(userId))).toHaveLength(0);

    const listed = async (view: 'active' | 'archived' | 'all' | 'unfinished'): Promise<boolean> =>
      (await OrderService.adminList(view) as Array<{ _id: unknown }>).some((order) => String(order._id) === started.orderId);
    expect([await listed('active'), await listed('all'), await listed('unfinished')]).toEqual([false, false, true]);
    // Staff must see it as soon as it needs a decision, address or not.
    await OrderModel.updateOne({ _id: started.orderId }, { $set: { fastrrReview: true } });
    expect([await listed('active'), await listed('unfinished')]).toEqual([true, false]);
  });

  it('stays off unless signed-out checkout is switched on', async () => {
    Object.assign(settings, { FASTRR_GUEST_CHECKOUT_ENABLED: false });
    const { sessionId } = await guestBag();
    await expect(OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'off-' + sessionId, expectedCartVersion: 2 }))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  async function sharedSize(stock: number) {
    const variant = new Types.ObjectId();
    const product = await ProductModel.create({
      title: 'Limited size', slug: 'limited-size-' + variant, description: 'Test', richDescription: 'Test',
      category: new Types.ObjectId(), basePrice: 1999,
      variants: [{ _id: variant, sku: 'LIMIT-' + variant, size: 'M', color: 'Black', colorHex: '#000000', price: 1999, stock }]
    });
    products.push(product._id);
    variants.push(String(variant));
    provider.createSession.mockImplementation(async () => ({
      token: 'guest-token', expires_at: new Date(Date.now() + 600_000).toISOString(), data: { order_id: new Types.ObjectId().toString() }
    }));
    /** A new browser session with its own bag of this size, asking to check out. */
    const checkout = async (quantity: number, visitorIp: string) => {
      const sessionId = 'guest-' + new Types.ObjectId().toString();
      sessions.push(sessionId);
      await CartModel.create({ sessionId, version: 2, expiresAt: new Date(Date.now() + 60_000), items: [{ product: product._id, variant, price: 1999, quantity }] });
      return OrderService.startFastrrGuest(sessionId, undefined, { idempotencyKey: 'limit-' + sessionId, expectedCartVersion: 2 }, visitorIp);
    };
    const left = async () => (await ProductModel.findById(product._id).lean())?.variants[0]?.stock;
    return { checkout, left };
  }

  it('takes no more than five of one size in an order', async () => {
    const { checkout, left } = await sharedSize(30);
    await expect(checkout(6, '203.0.113.10')).rejects.toMatchObject({ statusCode: 409 });
    expect(await left()).toBe(30);
    await expect(checkout(5, '203.0.113.11')).resolves.toMatchObject({ state: 'pending' });
    expect(await left()).toBe(25);
  });

  it('counts one visitor’s open checkouts together, whatever session they claim to be', async () => {
    const { checkout, left } = await sharedSize(30);
    await checkout(3, '203.0.113.20');
    await expect(checkout(3, '203.0.113.20')).rejects.toMatchObject({ statusCode: 429 });
    await expect(checkout(3, '203.0.113.21')).resolves.toMatchObject({ state: 'pending' });
    expect(await left()).toBe(24);
  });

  it('counts checkouts that arrive together, including from one IPv6 network', async () => {
    const { checkout, left } = await sharedSize(30);
    const results = await Promise.allSettled([1, 2, 3, 4, 5].map(device => checkout(2, `2001:db8:1:2::${device}`)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(2);
    expect(await left()).toBe(26);
  });
});
