import express from 'express';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderModel } from '../models/order.model.js';
import { CartModel } from '../models/cart.model.js';
import { LogisticsJobModel } from '../models/logistics-job.model.js';
import { FastrrCatalogIdModel } from '../models/fastrr-catalog-id.model.js';
import { ProductModel } from '../models/product.model.js';
import { SiteSettingsModel } from '../models/site-settings.model.js';
import { ShipmentModel } from '../models/shipment.model.js';
import type { FastrrOrderDetails } from './fastrr-checkout-client.js';

const provider = vi.hoisted(() => ({ fetchOrder: vi.fn(), createSession: vi.fn() }));
vi.mock('./fastrr-checkout-client.js', async importOriginal => {
  const original = await importOriginal<typeof import('./fastrr-checkout-client.js')>();
  return { ...original, createFastrrCheckoutClient: () => provider };
});

const token = 'W'.repeat(43);
Object.assign(process.env, {
  APP_ENV: 'development', REDIS_URL: 'redis://127.0.0.1:6379',
  RAZORPAY_KEY_ID: 'rzp_test_fastrr', RAZORPAY_KEY_SECRET: 'test',
  JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), SENDGRID_API_KEY: 'test',
  FASTRR_WEBHOOK_TOKEN: token
});

const app = express();
const users: Types.ObjectId[] = [];
const orderIds: string[] = [];
const address = { fullName: 'Test Buyer', phone: '9876543210', line1: 'Test street', city: 'New Delhi', state: 'Delhi', country: 'India', postalCode: '110001' };
const providerAddress = { first_name: 'Test', last_name: 'Buyer', phone: '9876543210', line1: 'Test street', city: 'New Delhi', state: 'Delhi', country: 'India', pincode: '110001' };
let OrderService: typeof import('./order.service.js').OrderService;
let settings: typeof import('../config/env.js').env;

beforeAll(async () => {
  const { env } = await import('../config/env.js');
  settings = env;
  // Transport is mocked. Supply synthetic credentials after isolation validation.
  Object.assign(env, { FASTRR_API_KEY: 'test', FASTRR_API_SECRET: 'test' });
  const { fastrrWebhookRouter } = await import('../routes/v1/fastrr-checkout.routes.js');
  const { errorHandler } = await import('../middleware/error.middleware.js');
  ({ OrderService } = await import('./order.service.js'));
  app.use(express.json());
  app.use('/webhook', fastrrWebhookRouter);
  app.use(errorHandler);
  await mongoose.connect(process.env.MONGODB_URI!);
  await Promise.all([OrderModel.init(), CartModel.init(), LogisticsJobModel.init(), ProductModel.init(), FastrrCatalogIdModel.init()]);
});

beforeEach(() => { provider.fetchOrder.mockReset(); provider.createSession.mockReset(); });

afterAll(async () => {
  if (mongoose.connection.readyState !== 1) return;
  await Promise.all([
    OrderModel.deleteMany({ user: { $in: users } }),
    CartModel.deleteMany({ user: { $in: users } }),
    ShipmentModel.deleteMany({ order: { $in: orderIds } }),
    LogisticsJobModel.deleteMany({ dedupeKey: { $in: orderIds.flatMap(id => ['order-created:' + id, 'create-order:' + id, 'cancel-provider-order:' + id]) } })
  ]);
  await mongoose.disconnect();
});

async function fixture(cod = false) {
  const user = new Types.ObjectId();
  users.push(user);
  const product = new Types.ObjectId();
  const variant = new Types.ObjectId();
  const fastrrOrderId = new Types.ObjectId().toString();
  const cart = await CartModel.create({ user, version: 4, items: [{ product, variant, quantity: 1, price: 899 }], expiresAt: new Date(Date.now() + 60_000) });
  const order = await OrderModel.create({
    user, shippingAddress: address, billingAddress: address, paymentProvider: 'fastrr',
    items: [{ product, variant, sku: 'TEST-F', quantity: 1, price: 899, title: 'Test item', image: '/test.webp' }],
    fastrrOrderId, fastrrVariantIds: [85672123], fastrrToken: 'test-session-token', fastrrCartId: cart._id,
    checkoutCartVersion: cart.version, stockReserved: true,
    fastrrNextSyncAt: new Date(Date.now() + 300_000),
    paymentMethod: cod ? 'cod' : 'fastrr', paymentMode: cod ? 'cod' : 'online',
    subtotal: 899, tax: 42.81, shipping: 0, discount: 0, codFee: cod ? 49 : 0,
    total: cod ? 948 : 899, amountDue: cod ? 948 : 899
  });
  await OrderModel.updateOne({ _id: order._id }, { $set: { updatedAt: new Date(Date.now() - 20_000) } }, { timestamps: false });
  orderIds.push(order.id);
  const details: FastrrOrderDetails = {
    order_id: fastrrOrderId, status: 'SUCCESS', payment_type: cod ? 'CASH_ON_DELIVERY' : 'PREPAID',
    payment_status: cod ? 'Pending' : 'Success', shipping_plan: 'Standard', shipping_charges: 0,
    subtotal_price: 899, total_discount: 0, cod_charges: cod ? 49 : 0, total_amount_payable: order.total,
    cart_data: { items: [{ variant_id: '85672123', quantity: 1 }] },
    shipping_address: providerAddress, billing_address: providerAddress,
    payments: cod ? [] : [{ txn_id: 'test-payment', amount_received: 899, payment_status: 'Success' }]
  };
  return { user, order, cart, details };
}

describe('Fastrr order webhooks and settlement', () => {
  it('limits TESTSRC to the pilot customer and reserves the discounted cart once', async () => {
    const user = new Types.ObjectId();
    users.push(user);
    const variant = new Types.ObjectId();
    const product = await ProductModel.create({
      title: 'Fastrr test product', slug: 'fastrr-test-' + variant,
      description: 'Test', richDescription: 'Test', category: new Types.ObjectId(), basePrice: 899,
      variants: [{ _id: variant, sku: 'FASTRR-TEST-' + variant, size: 'M', color: 'Black', colorHex: '#000000', price: 899, stock: 5 }]
    });
    const original = { ...settings };
    const id = new Types.ObjectId().toString();
    const shippingSettings = vi.spyOn(SiteSettingsModel, 'findOne');
    shippingSettings.mockReturnValue({ select: () => ({ lean: async () => ({ standardShippingRate: 0 }) }) } as never);
    try {
      Object.assign(settings, {
        APP_ENV: 'production', FASTRR_CATALOG_ENABLED: true, FASTRR_CHECKOUT_ENABLED: true,
        FASTRR_CHECKOUT_CUSTOMER_IDS: String(user), FASTRR_TESTSRC_ENABLED: true, FASTRR_SHIPMENT_OWNER: 'fastrr', CLIENT_URL: 'https://cruisin.example'
      });
      await CartModel.create({ user, version: 4, expiresAt: new Date(Date.now() + 60_000), items: [{ product: product._id, variant, price: 1, quantity: 2 }] });
      provider.createSession.mockResolvedValue({ token: 'test-token', expires_at: new Date(Date.now() + 60_000).toISOString(), data: { order_id: id } });
      const input = {
        shippingAddress: address, billingAddress: address, expectedCartVersion: 4,
        paymentMethod: 'razorpay' as const, paymentMode: 'online' as const, idempotencyKey: 'fastrr-test-attempt'
      };
      const otherUser = new Types.ObjectId().toString();
      await expect(OrderService.startFastrr(otherUser, input)).rejects.toMatchObject({ statusCode: 404 });
      await expect(OrderService.checkout(String(user), input)).rejects.toMatchObject({ statusCode: 409 });
      await expect(OrderService.createCodOrder(String(user), input)).rejects.toMatchObject({ statusCode: 409 });
      const first = await OrderService.startFastrr(String(user), input);
      const again = await OrderService.startFastrr(String(user), input);
      expect(first).toEqual({ orderId: expect.any(String), state: 'pending', token: 'test-token' });
      expect(again).toEqual(first);
      const refreshedQuote = { ...input, logisticsQuoteId: 'refreshed-quote' };
      await expect(OrderService.startFastrr(String(user), refreshedQuote)).resolves.toEqual(first);
      await expect(OrderService.existingFastrrAttempt(String(user), refreshedQuote)).resolves.toEqual(first);
      await expect(OrderService.startFastrr(String(user), {
        ...refreshedQuote, shippingAddress: { ...address, postalCode: '110002' }
      })).rejects.toMatchObject({ statusCode: 409 });
      await expect(OrderService.startFastrr(String(user), {
        ...refreshedQuote, expectedCartVersion: 5
      })).rejects.toMatchObject({ statusCode: 409 });
      expect(provider.createSession).toHaveBeenCalledTimes(1);
      expect(provider.createSession).toHaveBeenCalledWith(expect.objectContaining({
        discount: { amount: 1780.02, couponCode: 'TESTSRC' }
      }));
      expect(await OrderModel.findById(first.orderId).lean()).toMatchObject({
        subtotal: 1798, discount: 1780.02, couponCode: 'TESTSRC', total: 17.98, stockReserved: true
      });
      settings.FASTRR_CHECKOUT_ONLY = true;
      await expect(OrderService.checkout(otherUser, input)).rejects.toMatchObject({ statusCode: 409 });
      settings.FASTRR_CHECKOUT_ONLY = false;
      expect((await ProductModel.findById(product._id).lean())?.variants[0]?.stock).toBe(3);
      await expect(OrderService.startFastrr(String(user), { ...input, idempotencyKey: 'another-attempt' })).rejects.toMatchObject({ statusCode: 409 });
      await expect(OrderService.startFastrr(String(user), { idempotencyKey: 'new-browser', expectedCartVersion: 4 })).resolves.toEqual(first);
      await CartModel.updateOne({ user }, { $inc: { version: 1 } });
      await expect(OrderService.startFastrr(String(user), { idempotencyKey: 'changed-bag', expectedCartVersion: 5 })).resolves.toEqual({
        orderId: first.orderId, state: 'pending', token: undefined
      });
      await CartModel.updateOne({ user }, { $set: { version: 4 } });
      await OrderModel.updateOne({ _id: first.orderId }, {
        $set: { fastrrSessionExpiresAt: new Date(Date.now() - 1_000) }
      });
      provider.fetchOrder.mockResolvedValue({ order_id: id, status: 'INITIATED', payment_status: 'Pending' });
      await expect(OrderService.startFastrr(String(user), { idempotencyKey: 'fastrr-hosted-attempt', expectedCartVersion: 4 })).resolves.toMatchObject({
        orderId: first.orderId, state: 'pending'
      });
      expect(provider.createSession).toHaveBeenCalledTimes(1);
      provider.fetchOrder.mockResolvedValue({ order_id: id, status: 'INITIATED', payment_status: null, payments: null });
      await CartModel.updateOne({ user }, { $set: { version: 5, 'items.0.quantity': 1 } });
      const hostedId = new Types.ObjectId().toString();
      provider.createSession.mockResolvedValue({ token: 'hosted-token', expires_at: new Date(Date.now() + 60_000).toISOString(), data: { order_id: hostedId } });
      const hosted = { idempotencyKey: 'fastrr-hosted-attempt', expectedCartVersion: 5 };
      const direct = await OrderService.startFastrr(String(user), hosted);
      expect(direct).toMatchObject({ token: 'hosted-token' });
      expect(await OrderModel.findById(first.orderId).lean()).toMatchObject({ orderStatus: 'cancelled', stockReserved: false });
      await expect(OrderService.startFastrr(String(user), hosted)).resolves.toEqual(direct);
      expect(await OrderModel.findById(direct.orderId).lean()).toMatchObject({
        fastrrHostedDelivery: true, orderStatus: 'pending', total: 8.99
      });
      expect((await OrderModel.findById(direct.orderId).lean())?.shippingAddress).toBeUndefined();
    } finally {
      Object.assign(settings, original);
      shippingSettings.mockRestore();
      await ProductModel.deleteOne({ _id: product._id });
      await FastrrCatalogIdModel.deleteOne({ _id: 'variant:' + variant });
    }
  });

  it('rejects unauthenticated callbacks and reconciles duplicate notifications exactly once', async () => {
    const { order, cart, details } = await fixture();
    const event = { order_id: details.order_id, payment_status: 'Failed', total_amount_payable: 1 };
    await request(app).post('/webhook/orders').send(event).expect(401);
    await request(app).post('/webhook/orders').set('x-fastrr-webhook-token', token).send(event).expect(200);
    await request(app).post('/webhook/orders').set('x-fastrr-webhook-token', token).send(event).expect(200);
    provider.fetchOrder.mockResolvedValue(details);
    const processed = await Promise.all([OrderService.processFastrrCheckout(), OrderService.processFastrrCheckout()]);
    expect(processed.filter(Boolean)).toHaveLength(1);
    await OrderService.finalizeFastrr(order.id, details);
    expect(provider.fetchOrder).toHaveBeenCalledExactlyOnceWith(details.order_id);
    const stored = await OrderModel.findById(order.id).select('+fastrrToken').lean();
    expect(stored).toMatchObject({ orderStatus: 'confirmed', paymentStatus: 'paid', amountPaid: 899, amountDue: 0 });
    expect(stored?.fastrrToken).toBeUndefined();
    expect(stored?.paymentAttempts).toHaveLength(1);
    expect(await LogisticsJobModel.countDocuments({ dedupeKey: 'order-created:' + order.id })).toBe(1);
    expect(await CartModel.exists({ _id: cart._id })).toBeNull();
  });

  it('records COD as outstanding and keeps a cart changed after checkout started', async () => {
    const { order, cart, details } = await fixture(true);
    await CartModel.updateOne({ _id: cart._id }, { $inc: { version: 1 } });
    await OrderService.finalizeFastrr(order.id, details);
    expect(await OrderModel.findById(order.id).lean()).toMatchObject({ orderStatus: 'placed', paymentStatus: 'cod_pending', amountPaid: 0, amountDue: 948 });
    expect(await CartModel.exists({ _id: cart._id })).not.toBeNull();
  });

  it('takes delivery and the exact paid amount from Fastrr for a hosted checkout', async () => {
    const { order, details } = await fixture();
    await OrderModel.updateOne({ _id: order._id }, {
      $set: { fastrrHostedDelivery: true },
      $unset: { shippingAddress: 1, billingAddress: 1 }
    });
    await OrderService.finalizeFastrr(order.id, {
      ...details, shipping_plan: 'Express', shipping_charges: 80, total_amount_payable: 979,
      payments: [{ txn_id: 'test-hosted-payment', amount_received: 979, payment_status: 'Success' }]
    });
    expect(await OrderModel.findById(order.id).lean()).toMatchObject({
      orderStatus: 'confirmed', paymentStatus: 'paid', shipping: 80, amountPaid: 979, amountDue: 0,
      shippingMethod: 'express', shippingAddress: { postalCode: '110001' }
    });
  });

  it('holds a hosted checkout for review if the provider total does not include its quoted delivery fee', async () => {
    const { order, details } = await fixture();
    await OrderModel.updateOne({ _id: order._id }, { $set: { fastrrHostedDelivery: true } });
    await OrderService.finalizeFastrr(order.id, { ...details, shipping_charges: 80 });
    expect(await OrderModel.findById(order.id).lean()).toMatchObject({
      fastrrReview: true, paymentStatus: 'pending', amountPaid: 0
    });
  });

  it('prepares local tracking without booking a duplicate Fastrr-owned shipment', async () => {
    const { logisticsConfig } = await import('../config/logistics.js');
    const { LogisticsService } = await import('./logistics/logistics.service.js');
    const { order, details } = await fixture();
    const originalConfig = { ...logisticsConfig };
    const originalOwner = settings.FASTRR_SHIPMENT_OWNER;
    const [item] = order.items;
    try {
      await ProductModel.create({
        _id: item!.product, title: 'Fastrr fulfillment test', slug: 'fastrr-fulfillment-' + order.id,
        description: 'Test', richDescription: 'Test', category: new Types.ObjectId(), basePrice: 899,
        variants: [{ _id: item!.variant, sku: 'FASTRR-FULFILLMENT-' + order.id, size: 'M', color: 'Black', colorHex: '#000000', price: 899, stock: 5 }]
      });
      Object.assign(logisticsConfig, { enabled: true, autoCreateOrder: true });
      settings.FASTRR_SHIPMENT_OWNER = 'fastrr';
      await OrderService.finalizeFastrr(order.id, details);
      await OrderModel.updateOne({ _id: order._id }, {
        $set: { confirmationEmailSentAt: new Date(), customerSnapshotSynchronizedAt: new Date() }
      });
      await OrderService.processOrderCreatedOutbox(order.id);
      const draft = await ShipmentModel.findOne({ order: order._id, shipmentType: 'forward' }).lean();
      expect(draft).toMatchObject({ shipmentStatus: 'draft', sourceOrderId: order.orderNumber ?? order.id });
      expect(await LogisticsJobModel.exists({ dedupeKey: 'create-order:' + order.id })).toBeNull();
      await expect(LogisticsService.createProviderOrder(String(draft?._id))).rejects.toMatchObject({
        statusCode: 409,
        message: 'Fastrr creates the shipment for this order. Use its existing shipment for tracking.'
      });
    } finally {
      settings.FASTRR_SHIPMENT_OWNER = originalOwner;
      Object.assign(logisticsConfig, originalConfig);
      await ProductModel.deleteOne({ _id: item!.product });
    }
  });

  it('books a Fastrr order in Shiprocket when Cruisin owns shipping, syncs it, and cancels it there with the order', async () => {
    const { logisticsConfig } = await import('../config/logistics.js');
    const { LogisticsService } = await import('./logistics/logistics.service.js');
    const { getLogisticsProvider } = await import('./logistics/provider-factory.js');
    const booked = await fixture();
    const linked = await fixture();
    const originalConfig = { ...logisticsConfig };
    const originalOwner = settings.FASTRR_SHIPMENT_OWNER;
    const products = [booked, linked].map(({ order }) => order.items[0]!);
    try {
      for (const [index, item] of products.entries()) {
        await ProductModel.create({
          _id: item.product, title: 'Cruisin shipped test', slug: 'cruisin-shipped-' + index + '-' + item.product,
          description: 'Test', richDescription: 'Test', category: new Types.ObjectId(), basePrice: 899,
          variants: [{ _id: item.variant, sku: 'CRUISIN-SHIP-' + item.variant, size: 'M', color: 'Black', colorHex: '#000000', price: 899, stock: 5 }]
        });
      }
      Object.assign(logisticsConfig, { enabled: true, autoCreateOrder: true });
      settings.FASTRR_SHIPMENT_OWNER = 'cruisin';
      const provider = getLogisticsProvider();
      const create = vi.spyOn(provider, 'createOrder');
      const cancel = vi.spyOn(provider, 'cancelOrder');

      await OrderService.finalizeFastrr(booked.order.id, booked.details);
      await OrderModel.updateOne({ _id: booked.order._id }, { $set: { confirmationEmailSentAt: new Date(), customerSnapshotSynchronizedAt: new Date() } });
      await OrderService.processOrderCreatedOutbox(booked.order.id);
      expect(await LogisticsJobModel.exists({ dedupeKey: 'create-order:' + booked.order.id })).not.toBeNull();
      await LogisticsService.createProviderOrderForOrder(booked.order.id);
      const shipment = await ShipmentModel.findOne({ order: booked.order._id, shipmentType: 'forward' }).lean();
      expect(create).toHaveBeenCalledTimes(1);
      expect(shipment?.providerOrderId).toBeTruthy();
      // A finished parcel still waiting for its bill never goes ahead of one that is on the way.
      const done = await ShipmentModel.create({ ...shipment, _id: new Types.ObjectId(), idempotencyKey: 'done-' + booked.order.id,
        shipmentStatus: 'delivered', awb: 'DONE' + booked.order.id, providerOrderId: 'done-order-' + booked.order.id,
        providerShipmentId: 'done-shipment-' + booked.order.id, createdAt: new Date() });
      const sync = vi.spyOn(LogisticsService, 'reconcileShiprocketShipment').mockResolvedValue({ changed: false });
      await LogisticsService.syncDueShiprocketShipments(100);
      const order = sync.mock.calls.map(([id]) => id);
      expect(order).toContain(String(done._id));
      expect(order.indexOf(String(shipment!._id))).toBeLessThan(order.indexOf(String(done._id)));
      sync.mockRestore();
      expect(await LogisticsService.syncDueShiprocketShipments(100)).toBeGreaterThan(0);
      expect((await ShipmentModel.findById(shipment!._id).lean())?.lastSyncAttemptAt).toBeInstanceOf(Date);
      await done.deleteOne();

      await OrderService.cancel(booked.order.id);
      expect(await LogisticsJobModel.exists({ dedupeKey: 'cancel-provider-order:' + booked.order.id })).not.toBeNull();
      await LogisticsService.cancelProviderOrderForOrder(booked.order.id);
      expect(cancel).toHaveBeenCalledWith(shipment!.providerOrderId);
      expect((await ShipmentModel.findById(shipment!._id).lean())?.shipmentStatus).toBe('cancelled');

      // An order cancelled in the Shiprocket panel is cancelled here too, and its stock goes back.
      const external = await fixture();
      const item = external.order.items[0]!;
      await ProductModel.create({
        _id: item.product, title: 'Cruisin shipped test', slug: 'cruisin-shipped-external-' + item.product,
        description: 'Test', richDescription: 'Test', category: new Types.ObjectId(), basePrice: 899,
        variants: [{ _id: item.variant, sku: 'CRUISIN-SHIP-' + item.variant, size: 'M', color: 'Black', colorHex: '#000000', price: 899, stock: 5 }]
      });
      products.push(item);
      await OrderService.finalizeFastrr(external.order.id, external.details);
      await LogisticsService.createProviderOrderForOrder(external.order.id);
      const parcel = await ShipmentModel.findOne({ order: external.order._id, shipmentType: 'forward' }).lean();
      const stock = async () => (await ProductModel.findById(item.product).lean())!.variants[0]!.stock;
      const before = await stock();
      await provider.cancelOrder(parcel!.providerOrderId!);
      await LogisticsService.reconcileShiprocketShipment(String(parcel!._id), 'scheduled_reconciliation');
      expect(await OrderModel.findById(external.order._id).lean()).toMatchObject({ orderStatus: 'cancelled', cancellation: { details: 'Cancelled in Shiprocket' } });
      expect((await ShipmentModel.findById(parcel!._id).lean())?.shipmentStatus).toBe('cancelled');
      expect(await stock()).toBe(before + item.quantity);
      create.mockClear();

      // An order Shiprocket already holds is linked, never created a second time.
      await OrderService.finalizeFastrr(linked.order.id, linked.details);
      vi.spyOn(provider, 'findOrderByReference').mockResolvedValueOnce({ providerOrderId: '555001', channelOrderId: 'SR-EXISTING' });
      await LogisticsService.createProviderOrderForOrder(linked.order.id);
      expect(create).not.toHaveBeenCalled();
      expect(await ShipmentModel.findOne({ order: linked.order._id }).lean()).toMatchObject({ providerOrderId: '555001', sourceOrderId: 'SR-EXISTING' });
    } finally {
      vi.restoreAllMocks();
      settings.FASTRR_SHIPMENT_OWNER = originalOwner;
      Object.assign(logisticsConfig, originalConfig);
      await ProductModel.deleteMany({ _id: { $in: products.map(item => item.product) } });
    }
  });

  it('holds mismatched captures for review and restricts status to the order owner', async () => {
    const { order, user, details } = await fixture();
    await OrderService.finalizeFastrr(order.id, { ...details, total_amount_payable: 99 });
    expect(await OrderService.fastrrOrderStatus(String(user), order.id)).toEqual({ orderId: order.id, state: 'review' });
    await expect(OrderService.fastrrOrderStatus(new Types.ObjectId().toString(), order.id)).rejects.toMatchObject({ statusCode: 404 });
    expect(await OrderModel.findById(order.id).lean()).toMatchObject({ orderStatus: 'pending', paymentStatus: 'pending', fastrrReview: true });
    expect(await LogisticsJobModel.exists({ dedupeKey: 'order-created:' + order.id })).toBeNull();
  });
});
