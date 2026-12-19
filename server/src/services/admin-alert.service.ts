import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import twilio from 'twilio';
import { env } from '../config/env.js';
import { AdminAlertDeliveryModel, AdminAlertPreferencesModel } from '../models/admin-alert.model.js';
import { OrderModel } from '../models/order.model.js';
import { ExchangeRequestModel } from '../models/exchange-request.model.js';
import { ReturnRequestModel } from '../models/return-request.model.js';
import { OperationsNotificationModel } from '../models/operations-event.model.js';
import { logger } from '../utils/logger.js';
import { orderAlertImagePath } from './order-alert-image.service.js';

const settingsId = 'whatsapp';
const hasProvider = (template: string | undefined): boolean => Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN &&
  env.TWILIO_WHATSAPP_FROM && /^HX[a-f0-9]{32}$/i.test(template ?? ''));
type DeliveryStatus = 'local' | 'configured' | 'setup_required' | 'awaiting_approval' | 'template_unavailable' | 'provider_unavailable';
const approvalCache = new Map<string, { until: number; status: Promise<DeliveryStatus> }>();
const providerClient = () => twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, { timeout: 10_000 });

async function statusFor(template: string | undefined): Promise<DeliveryStatus> {
  if (env.APP_ENV !== 'production') return 'local';
  if (!template || !hasProvider(template)) return 'setup_required';
  const now = Date.now();
  const cached = approvalCache.get(template);
  if (cached && cached.until > now) return cached.status;
  const status = (async (): Promise<DeliveryStatus> => {
    try {
      const approval = await providerClient().content.v1.contents(template).approvalFetch().fetch();
      const current = String(approval.whatsapp?.status ?? '').toLowerCase();
      if (current === 'approved') return 'configured';
      if (['rejected', 'paused', 'disabled'].includes(current)) return 'template_unavailable';
      return 'awaiting_approval';
    } catch {
      return 'provider_unavailable';
    }
  })();
  approvalCache.set(template, { until: now + 60_000, status });
  return status;
}

async function getOrderAlertTemplate() {
  const customerTemplate = env.TWILIO_ADMIN_ORDER_CUSTOMER_ALERT_CONTENT_SID;
  const customerStatus = customerTemplate ? await statusFor(customerTemplate) : undefined;
  if (customerStatus === 'configured') {
    return { sid: customerTemplate, status: customerStatus, includeCustomer: true };
  }
  const legacyTemplate = env.TWILIO_ADMIN_ORDER_ALERT_CONTENT_SID;
  const legacyStatus = await statusFor(legacyTemplate);
  if (legacyStatus === 'configured') {
    return { sid: legacyTemplate, status: legacyStatus, includeCustomer: false };
  }
  return { sid: undefined, status: customerStatus ?? legacyStatus, includeCustomer: false };
}

export async function getAdminAlertSettings() {
  const [preferences, delivery, orderTemplate] = await Promise.all([
    AdminAlertPreferencesModel.findById(settingsId).lean(),
    statusFor(env.TWILIO_ADMIN_ALERT_CONTENT_SID),
    getOrderAlertTemplate(),
  ]);
  return {
    recipients: preferences?.recipients ?? [],
    delivery,
    orderDelivery: orderTemplate.status,
  };
}

export async function saveAdminAlertSettings(recipients: string[]) {
  const values = [...new Set(recipients)];
  const wasDisabled = { $eq: [{ $size: { $ifNull: ['$recipients', []] } }, 0] };
  const resetCursor = { $and: [values.length > 0, wasDisabled] };
  await AdminAlertPreferencesModel.updateOne({ _id: settingsId }, [{
    $set: {
      recipients: values,
      enabledSince: { $cond: [resetCursor, '$$NOW', '$enabledSince'] },
      cursors: { $cond: [resetCursor, {}, '$cursors'] },
    },
  }], { upsert: true, updatePipeline: true });
  return getAdminAlertSettings();
}

type EventRow = {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  orderNumber?: string | null;
  items?: { sku: string }[];
  dedupeKey?: string;
};
type Cursor = { at: Date; id: Types.ObjectId };
const category: Record<string, string> = {
  orders: 'New order', returns: 'Return request', exchanges: 'Exchange request', employee: 'Employee website activity',
};

const sources = ['orders', 'returns', 'exchanges', 'employee'] as const;
type Source = typeof sources[number];

export function orderAlertSkuSummary(items: { sku: string }[]): string {
  const skus = [...new Set(items.map(({ sku }) => sku.trim().replace(/\s+/g, ' ')).filter(Boolean))];
  const text = skus.join(', ');
  if (text.length <= 700) return text || 'See order in Cruisin Admin';
  const lastCompleteSku = text.lastIndexOf(', ', 645);
  return lastCompleteSku > 0 ? text.slice(0, lastCompleteSku) + ' (see photo for all SKUs)' : 'See photo for all SKUs';
}

async function orderAlertCustomerName(orderId: string): Promise<string> {
  const order = await OrderModel.findById(orderId).select('shippingAddress.fullName billingAddress.fullName').lean();
  const name = order?.shippingAddress?.fullName?.trim() || order?.billingAddress?.fullName?.trim() || 'Name unavailable';
  const characters = Array.from(name.replace(/\s+/g, ' '));
  return characters.length > 100 ? characters.slice(0, 99).join('') + '…' : characters.join('');
}

async function collectEvents(enabledSources: Source[], cutoff: Date | undefined): Promise<void> {
  const preferences = await AdminAlertPreferencesModel.findById(settingsId);
  if (!preferences?.enabledSince || !preferences.recipients.length) return;
  const { enabledSince, recipients } = preferences;
  const since = cutoff && cutoff > enabledSince ? cutoff : enabledSince;
  for (const source of enabledSources) {
    const cursor = preferences.cursors?.get(source) as Cursor | undefined;
    const date = source === 'employee' ? 'createdAt' : 'updatedAt';
    const query = {
      $and: [
        { createdAt: { $gte: since } },
        cursor ? { $or: [{ [date]: { $gt: cursor.at } }, { [date]: cursor.at, _id: { $gt: cursor.id } }] } : {},
      ],
    };
    const sort = { [date]: 1 as const, _id: 1 as const };
    const rows: EventRow[] = await (async () => {
      switch (source) {
        case 'orders': return OrderModel.find({
          ...query, isTestOrder: { $ne: true }, isAnalyticsTestData: { $ne: true },
          paymentStatus: { $in: ['paid', 'partially_paid', 'cod_pending', 'cod_collected', 'refunded', 'partially_refunded'] },
        }).select('createdAt updatedAt orderNumber items.sku').sort(sort).limit(50).lean();
        case 'returns': return ReturnRequestModel.find({ ...query, status: { $ne: 'payment_pending' } }).select('createdAt updatedAt').sort(sort).limit(50).lean();
        case 'exchanges': return ExchangeRequestModel.find({ ...query, status: { $ne: 'payment_pending' } }).select('createdAt updatedAt').sort(sort).limit(50).lean();
        case 'employee': return OperationsNotificationModel.find(query).select('createdAt updatedAt dedupeKey').sort(sort).limit(50).lean();
      }
    })();
    for (const row of rows) {
      const operationsKey = row.dedupeKey?.split(':').slice(0, -1).join(':');
      const eventKey = operationsKey || String(row._id);
      const reference = row.orderNumber || (operationsKey
        ? createHash('sha256').update(operationsKey).digest('hex').slice(0, 12).toUpperCase()
        : String(row._id).toUpperCase());
      const order = source === 'orders' ? {
        orderId: String(row._id),
        skus: orderAlertSkuSummary(row.items ?? []),
      } : {};
      await AdminAlertDeliveryModel.bulkWrite(recipients.map(recipient => ({
        updateOne: {
          filter: { _id: createHash('sha256').update(JSON.stringify([source, eventKey, recipient])).digest('hex') },
          update: { $setOnInsert: { ...order, recipient, category: category[source], reference, status: 'queued', nextAttempt: new Date(), attempts: 0, createdAt: new Date(), updatedAt: new Date() } },
          upsert: true, timestamps: false,
        },
      })));
    }
    const last = rows.at(-1);
    if (last) {
      const field = 'cursors.' + source;
      await AdminAlertPreferencesModel.updateOne({
        _id: settingsId, enabledSince,
        ...(cursor ? { [field + '.at']: cursor.at, [field + '.id']: cursor.id } : { [field]: { $exists: false } }),
      }, { $set: { [field]: { at: last[date], id: last._id } } });
    }
  }
}

export async function processAdminAlerts(): Promise<void> {
  if (env.APP_ENV !== 'production') return;
  const generalTemplate = env.TWILIO_ADMIN_ALERT_CONTENT_SID;
  const [orderTemplate, generalStatus] = await Promise.all([getOrderAlertTemplate(), statusFor(generalTemplate)]);
  const ordersReady = orderTemplate.status === 'configured';
  const generalReady = generalStatus === 'configured';
  const enabledSources = sources.filter(source => source === 'orders' ? ordersReady : generalReady);
  if (!enabledSources.length) return;
  const cutoff = env.WHATSAPP_ADMIN_ALERTS_START_AT ? new Date(env.WHATSAPP_ADMIN_ALERTS_START_AT) : undefined;
  await collectEvents(enabledSources, cutoff);
  // An interrupted submission has an unknown outcome. Retrying it could send a duplicate.
  await AdminAlertDeliveryModel.updateMany(
    { status: 'sending', updatedAt: { $lt: new Date(Date.now() - 5 * 60_000) } },
    { $set: { status: 'failed' } },
  );
  const provider = providerClient();
  const ready = [
    ...(ordersReady ? [{ orderId: { $exists: true } }] : []),
    ...(generalReady ? [{ orderId: { $exists: false }, category: { $ne: category.orders } }] : []),
  ];
  for (let count = 0; count < 10; count += 1) {
    const delivery = await AdminAlertDeliveryModel.findOneAndUpdate(
      { status: 'queued', nextAttempt: { $lte: new Date() }, $or: ready, ...(cutoff ? { createdAt: { $gte: cutoff } } : {}) },
      { $set: { status: 'sending' }, $inc: { attempts: 1 } },
      { returnDocument: 'after', sort: { nextAttempt: 1 } },
    );
    if (!delivery) return;
    const active = await AdminAlertPreferencesModel.exists({ _id: settingsId, recipients: delivery.recipient });
    if (!active) {
      await delivery.updateOne({ status: 'skipped' });
      continue;
    }
    let providerSid: string;
    let startedSubmission = false;
    try {
      let variables: Record<number, string> = { 1: delivery.category, 2: delivery.reference };
      if (delivery.orderId) {
        const skus = delivery.skus || 'See order in Cruisin Admin';
        const image = orderAlertImagePath(delivery.orderId);
        variables = orderTemplate.includeCustomer
          ? { 1: delivery.reference, 2: await orderAlertCustomerName(delivery.orderId), 3: skus, 4: image }
          : { 1: delivery.reference, 2: skus, 3: image };
      }
      startedSubmission = true;
      const message = await provider.messages.create({
        from: 'whatsapp:' + env.TWILIO_WHATSAPP_FROM?.replace(/^whatsapp:/, ''),
        to: 'whatsapp:' + delivery.recipient,
        contentSid: delivery.orderId ? orderTemplate.sid : generalTemplate,
        contentVariables: JSON.stringify(variables),
      });
      providerSid = message.sid;
    } catch (error) {
      const status = (error as { status?: number }).status;
      const retry = (!startedSubmission || status === 429) && delivery.attempts < 4;
      await delivery.updateOne({ status: retry ? 'queued' : 'failed', nextAttempt: new Date(Date.now() + 60_000 * delivery.attempts) });
      logger.warn('Admin WhatsApp alert submission failed', { deliveryId: delivery.id, status });
      continue;
    }
    await delivery.updateOne({ status: 'submitted', providerSid });
  }
}
