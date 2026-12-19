import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { env } from '../config/env.js';
import { AdminAlertDeliveryModel, AdminAlertPreferencesModel } from '../models/admin-alert.model.js';
import { OrderModel } from '../models/order.model.js';
import { ProductModel } from '../models/product.model.js';
import { processAdminAlerts } from './admin-alert.service.js';
import { orderAlertImageOrderId, renderOrderAlertImage } from './order-alert-image.service.js';

const { send, approval } = vi.hoisted(() => ({
  send: vi.fn(async (_message: { to: string; contentSid: string; contentVariables: string }) => ({ sid: 'TEST-MESSAGE' })),
  approval: vi.fn(async () => ({ whatsapp: { status: 'approved' } })),
}));
vi.mock('twilio', () => ({ default: () => ({
  messages: { create: send },
  content: { v1: { contents: () => ({ approvalFetch: () => ({ fetch: approval }) }) } },
}) }));
const original = { ...env };
const orderNumber = 'CR-SYNTH-' + randomUUID();

beforeAll(async () => {
  await mongoose.connect(process.env.MONGODB_URI!);
});

afterAll(async () => {
  Object.assign(env, original);
  vi.unstubAllGlobals();
  await mongoose.disconnect();
});

it('upgrades order alerts after approval and sends one message with the customer, SKUs and photo per recipient', async () => {
  const legacyTemplate = `HX${'1'.repeat(32)}`;
  const customerTemplate = `HX${'2'.repeat(32)}`;
  Object.assign(env, {
    APP_ENV: 'production',
    CLIENT_URL: 'https://shop.example.test',
    TWILIO_ACCOUNT_SID: 'test-account',
    TWILIO_AUTH_TOKEN: 'test-token',
    TWILIO_WHATSAPP_FROM: '+919000000001',
    TWILIO_ADMIN_ALERT_CONTENT_SID: undefined,
    TWILIO_ADMIN_ORDER_ALERT_CONTENT_SID: undefined,
    TWILIO_ADMIN_ORDER_CUSTOMER_ALERT_CONTENT_SID: customerTemplate,
    WHATSAPP_ADMIN_ALERTS_START_AT: new Date().toISOString(),
  });
  const recipients = ['+919000000002', '+919000000004'];
  await AdminAlertPreferencesModel.replaceOne({ _id: 'whatsapp' }, {
    _id: 'whatsapp', recipients, enabledSince: new Date(Date.now() - 60_000),
  }, { upsert: true });
  const address = {
    fullName: 'Synthetic Customer', phone: '+919000000003',
    line1: 'Synthetic address', city: 'Delhi', state: 'Delhi', postalCode: '110001', country: 'India',
  };
  const items = ['NAVY-M', 'WHITE-L'].map(sku => ({
    product: new Types.ObjectId(), variant: new Types.ObjectId(), title: 'Test Hoodie',
    sku, quantity: 1, price: 1000, image: `https://shop.example.test/${sku}.jpg`,
  }));
  const orderDetails = {
    orderNumber, items,
    shippingAddress: address, billingAddress: address,
    paymentMethod: 'cod', paymentStatus: 'cod_pending', orderStatus: 'placed',
    subtotal: 2000, tax: 0, shipping: 0, total: 2000,
  } as const;
  await OrderModel.create(orderDetails);
  approval.mockResolvedValueOnce({ whatsapp: { status: 'pending' } });
  await processAdminAlerts();
  expect(send).not.toHaveBeenCalled();
  env.TWILIO_ADMIN_ORDER_ALERT_CONTENT_SID = legacyTemplate;

  await processAdminAlerts();
  await processAdminAlerts();
  expect(send).toHaveBeenCalledTimes(recipients.length);
  for (const [message] of send.mock.calls) {
    expect(message.contentSid).toBe(legacyTemplate);
    expect(JSON.parse(message.contentVariables)).toMatchObject({ 1: orderNumber, 2: 'NAVY-M, WHITE-L' });
  }

  const order = await OrderModel.create({
    ...orderDetails,
    orderNumber: orderNumber + '-CUSTOMER',
    shippingAddress: { ...address, fullName: 'Test  Name' },
  });
  send.mockClear();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  try {
    await processAdminAlerts();
    await processAdminAlerts();
  } finally {
    clock.mockRestore();
  }
  expect(send).toHaveBeenCalledTimes(recipients.length);
  expect(send.mock.calls.map(([message]) => message.to).sort()).toEqual(recipients.map(recipient => 'whatsapp:' + recipient));
  for (const [message] of send.mock.calls) {
    expect(message.contentSid).toBe(customerTemplate);
    const variables = JSON.parse(message.contentVariables) as Record<string, string>;
    expect(variables).toMatchObject({ 1: order.orderNumber, 2: 'Test Name', 3: 'NAVY-M, WHITE-L' });
    const match = /^api\/v1\/whatsapp-order-images\/(.+)\.jpg$/.exec(variables[4]);
    expect(match).not.toBeNull();
    expect(orderAlertImageOrderId(match![1])).toBe(order.id);
    expect(orderAlertImageOrderId(match![1] + 'tampered')).toBeNull();
  }

  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#123456' } }).png().toBuffer();
  const imageRequest = vi.fn(() => Promise.resolve(new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })));
  vi.stubGlobal('fetch', imageRequest);
  const collage = await renderOrderAlertImage(order.id);
  expect(imageRequest).toHaveBeenCalledTimes(2);
  expect(await sharp(collage!).metadata()).toMatchObject({ format: 'jpeg', width: 384, height: 184 });
  expect(await AdminAlertDeliveryModel.countDocuments({ orderId: order.id, status: 'submitted' })).toBe(recipients.length);
});

it('uses the current variant photo when an order snapshot URL stops working', async () => {
  env.CLIENT_URL = 'https://shop.example.test';
  const product = new Types.ObjectId();
  const variant = new Types.ObjectId();
  const sku = 'NAVY-M';
  const savedImage = 'https://shop.example.test/retired.jpg';
  const currentImage = 'https://shop.example.test/navy.jpg';
  await ProductModel.collection.insertOne({
    _id: product,
    variants: [{ _id: variant, sku, color: 'Navy', images: [{ url: currentImage }] }],
  });
  const orderId = new Types.ObjectId();
  await OrderModel.collection.insertOne({
    _id: orderId,
    items: [{ product, variant, sku, image: savedImage }],
  });

  const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#123456' } }).png().toBuffer();
  const imageRequest = vi.fn(async (url: URL) => {
    if (url.searchParams.get('url') === currentImage) {
      return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
    }
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal('fetch', imageRequest);
  const collage = await renderOrderAlertImage(String(orderId));
  expect(imageRequest.mock.calls.map(([url]) => url.searchParams.get('url'))).toEqual([savedImage, currentImage]);
  const centerPixel = await sharp(collage!).extract({ left: 96, top: 75, width: 1, height: 1 }).raw().toBuffer();
  expect([...centerPixel]).toEqual([18, 52, 87]);
});
