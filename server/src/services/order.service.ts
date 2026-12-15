import {reservePhysicalUnits,releasePhysicalUnits} from './physical-units.service.js';
import { recordOrderStockMovement } from './inventory-operations.service.js';
import crypto from 'node:crypto';
import mongoose,{ Types, type ClientSession } from 'mongoose';
import { env } from '../config/env.js';
import { visitorKey } from '../utils/client-address.js';
import { sha256 } from '../utils/generate-token.js';
import { redis } from '../config/redis.js';
import { logisticsConfig } from '../config/logistics.js';
import { CartModel } from '../models/cart.model.js';
import { CouponModel } from '../models/coupon.model.js';
import { SecurityEventModel } from '../models/security-event.model.js';
import { OrderModel } from '../models/order.model.js';
import { ShipmentModel } from '../models/shipment.model.js';
import { PaymentWebhookEventModel } from '../models/payment-webhook-event.model.js';
import { ProductModel, type ProductDocument } from '../models/product.model.js';
import { SiteSettingsModel } from '../models/site-settings.model.js';
import { UserModel } from '../models/user.model.js';
import type { CheckoutPaymentMode, PaymentMethod } from '../types/payment.types.js';
import { ApiError } from '../utils/api-error.js';
import { calculateCouponDiscount } from '../utils/coupon-discount.js';
import { calculateBundleDiscount, type BundleDiscountProduct } from '../utils/bundle-discount.js';
import { sendEmail } from '../utils/send-email.js';
import { logger } from '../utils/logger.js';
import { withMongoTransaction } from '../utils/mongo-transaction.js';
import { includedGstAmount, PRODUCT_GST_RATE } from './tax-rules.js';
import { recordPerformanceStage } from '../utils/request-performance.js';
import { calculateShippingRate, type ShippingMethod } from '../utils/shipping-rate.js';
import { PaymentService } from './payment.service.js';
import { AddressBookService } from './address-book.service.js';
import { LogisticsJobService } from './logistics/logistics-job.service.js';
import { shouldAutoCreateProviderOrder } from './logistics/logistics-automation.service.js';
import { LogisticsQuoteService, type PricedCartLine } from './logistics/logistics-quote.service.js';
import { LogisticsService } from './logistics/logistics.service.js';
import { assertCouponCustomerEligible, confirmCouponRedemption, couponUserUsageLimit, couponUsesForCustomer, releaseCouponRedemption, reserveCouponRedemption } from './coupon-redemption.service.js';
import { InvoiceService } from './invoice.service.js';
import { ReturnRefundReconciliationService } from './return-refund-reconciliation.service.js';
import { canQueueMeta, metaPurchaseReceipt, type MetaOrderAttribution } from './meta-attribution.js';
import { hashMetaEmail } from './meta-customer-data.js';
import { isMetaPurchaseConfirmed } from '@cruisin/contracts/meta-commerce';
import { FastrrCatalogService } from './fastrr-catalog.service.js';
import { createFastrrCheckoutClient, type FastrrOrderDetails } from './fastrr-checkout-client.js';
import { exceptUnfinishedCheckouts, unfinishedCheckout } from '../utils/order-filters.js';
import { verifyFastrrOrder, fastrrCheckoutAddresses, fastrrCheckoutSummary } from './fastrr-order-verification.js';
import { fastrrCheckoutCustomer, fastrrVerifiedPhone } from './fastrr-customer.service.js';

type AddressInput = Record<string, unknown>;
export type CheckoutInput = { shippingAddress: AddressInput; billingAddress: AddressInput; paymentMethod: PaymentMethod; paymentMode?: CheckoutPaymentMode; shippingMethod?: ShippingMethod; logisticsQuoteId?: string; couponCode?: string; expectedCartVersion?: number; idempotencyKey: string; metaEventId?: string; metaAttribution?: MetaOrderAttribution };

const enforceCartVersion = (cart: { version?: number | null }, expectedVersion?: number): void => {
  if (expectedVersion !== undefined && (cart.version ?? 0) !== expectedVersion) throw new ApiError(409, 'Your bag changed. Review it before placing the order.');
};

const idString = (value: unknown): string => value instanceof Types.ObjectId ? value.toString() : typeof value === 'string' ? value : value && typeof value === 'object' && '_id' in value ? String((value as { _id: unknown })._id) : '';
const money = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;
const reconcileReturnRefundSafely = async (orderId: string): Promise<void> => {
  try {
    await ReturnRefundReconciliationService.reconcileOrder(orderId);
  } catch (error) {
    logger.error('Order refund was saved but its return-request reconciliation failed', { orderId, error });
  }
};
const onlineReservationTtlMs = 15 * 60_000;
const fastrrPrivateFields = '+fastrrOrderId +fastrrToken +fastrrVariantIds +fastrrSessionExpiresAt +fastrrCartId';
const fastrrGraceMs = 60 * 60_000;
const fastrrClient = () => {
  if (!env.FASTRR_API_KEY || !env.FASTRR_API_SECRET) throw new ApiError(503, 'Checkout is temporarily unavailable');
  return createFastrrCheckoutClient({ apiKey: env.FASTRR_API_KEY, apiSecret: env.FASTRR_API_SECRET });
};

const isFastrrPilotCustomer = (userId: string): boolean =>
  Boolean(userId) && env.FASTRR_CHECKOUT_CUSTOMER_IDS.split(',').includes(userId);

export const fastrrCheckoutOnly = (): boolean => env.APP_ENV === 'production' && env.FASTRR_CHECKOUT_ONLY;
export const fastrrTestDiscount = (userId: string): boolean => env.FASTRR_TESTSRC_ENABLED && isFastrrPilotCustomer(userId);

const fastrrConfigured = (): boolean => Boolean(
  env.APP_ENV === 'production' && env.FASTRR_CHECKOUT_ENABLED && env.FASTRR_CATALOG_ENABLED && env.FASTRR_SHIPMENT_OWNER !== 'unconfirmed' &&
  env.FASTRR_API_KEY && env.FASTRR_API_SECRET && env.FASTRR_WEBHOOK_TOKEN && env.CLIENT_URL.startsWith('https://')
);
export const canStartFastrrCheckout = (userId: string): boolean =>
  fastrrConfigured() && Boolean(userId) && (fastrrCheckoutOnly() || isFastrrPilotCustomer(userId));
// Signed-out shoppers check out in Fastrr and verify their phone there, once.
export const canStartFastrrGuestCheckout = (): boolean =>
  fastrrConfigured() && fastrrCheckoutOnly() && env.FASTRR_GUEST_CHECKOUT_ENABLED;
const fastrrGuestClaimWindowMs = 24 * 60 * 60_000;
const claimHash = (claim: string): string => crypto.createHash('sha256').update(claim).digest('hex');

type FastrrOrder = InstanceType<typeof OrderModel>;

/** Empties the bag an order was placed from, unless the shopper has changed it since. */
const clearCheckedOutCart = async (order: FastrrOrder, session?: ClientSession): Promise<void> => {
  if (!order.fastrrCartId) return;
  const owners = [
    ...(order.fastrrGuestSessionId ? [{ sessionId: order.fastrrGuestSessionId, user: null }] : []),
    ...(order.user ? [{ user: order.user }] : [])
  ];
  await CartModel.deleteOne({
    _id: order.fastrrCartId, $and: [{ $or: owners }, cartVersionFilter(order.checkoutCartVersion ?? 0)]
  }, sessionOptions(session));
};

/** Records the discount Fastrr actually gave, releasing a Cruisin coupon the shopper replaced or removed. */
const applyFastrrDiscount = async (order: FastrrOrder, discount: number, codes: string[] | null | undefined, session?: ClientSession): Promise<void> => {
  if (money(order.discount) === money(discount)) return;
  const applied = (codes ?? []).map(code => code.trim().toUpperCase()).filter(code => code && code !== 'CRUISINBUNDLE');
  const kept = Boolean(order.couponCode) && discount > 0 && (!applied.length || applied.includes(order.couponCode!));
  if (order.couponCode && !kept) await releaseCouponRedemption(String(order._id), session);
  if (!kept) order.couponCode = applied[0];
  order.couponDiscount = order.couponCode ? discount : 0;
  order.bundleDiscount = 0;
  order.set('bundleDiscountLabel', undefined);
  order.discount = discount;
  order.tax = includedGstAmount(order.subtotal - discount);
};

/**
 * A signed-out shopper's coupon is counted once Fastrr says who they are. Returns the reason to hold the order
 * when that shopper has already had the coupon: they were quoted the price before anyone knew who they were.
 */
const countGuestCoupon = async (
  order: FastrrOrder, shopper: { customerId?: string; phone?: string }, session?: ClientSession
): Promise<string | undefined> => {
  if (!order.couponCode) return undefined;
  const coupon = await CouponModel.findOne({ code: order.couponCode }).session(session ?? null);
  if (!coupon) return undefined; // The coupon exists only in Fastrr.
  const { customerId, phone } = shopper;
  // An order that could not be linked may still come from a phone that has had the code, such as on a deleted account.
  const accounts = customerId ? [customerId] : phone
    ? (await UserModel.find({ $or: [{ phone }, { whatsappNumber: phone }] }).select('_id').session(session ?? null).lean()).map((account) => String(account._id))
    : [];
  for (const account of accounts) {
    if (await couponUsesForCustomer(account, coupon, session) >= couponUserUsageLimit(coupon)) {
      return `Coupon ${order.couponCode} was already used by this customer`;
    }
  }
  if (!customerId) return undefined;
  try {
    await reserveCouponRedemption({ customerId, coupon, orderId: order._id, status: 'confirmed', session });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // The code ran out or ended while the shopper was paying. Their price stands.
    order.timeline.push({ status: 'fastrr_coupon', timestamp: new Date(), note: `Coupon ${order.couponCode} went past its limit: ${error.message}` });
  }
  return undefined;
};

const fastrrStatus = (order: { _id: unknown; paymentStatus: string; fastrrReview?: boolean | null; orderStatus: string; cancellation?: { requestedBy?: string | null } | null }) => ({
  orderId: String(order._id),
  // A held checkout that staff cancelled has ended, so it no longer asks the shopper to wait for review.
  state: order.fastrrReview && order.cancellation?.requestedBy !== 'admin' ? 'review' as const
    : ['failed', 'cancelled'].includes(order.paymentStatus) ? 'expired' as const
    : order.orderStatus !== 'pending' ? 'confirmed' as const
    : 'pending' as const
});
type FastrrCheckoutState = ReturnType<typeof fastrrStatus>['state'];
const fastrrSessionResponse = (order: Parameters<typeof fastrrStatus>[0] & {
  fastrrSessionExpiresAt?: Date | null;
  fastrrToken?: string | null;
}) => {
  const status = fastrrStatus(order);
  return {
    ...status,
    token: status.state === 'pending' && order.fastrrSessionExpiresAt && order.fastrrSessionExpiresAt > new Date()
      ? order.fastrrToken ?? undefined : undefined
  };
};
const checkoutRequestHash = (input: CheckoutInput, legacyMetaEventId?: string | null): string => crypto.createHash('sha256').update(JSON.stringify({
  shippingAddress: input.shippingAddress,
  billingAddress: input.billingAddress,
  paymentMethod: input.paymentMethod,
  paymentMode: input.paymentMode,
  shippingMethod: input.shippingMethod,
  logisticsQuoteId: input.logisticsQuoteId,
  couponCode: input.couponCode?.toUpperCase(),
  expectedCartVersion: input.expectedCartVersion,
  metaEventId: legacyMetaEventId ?? undefined
})).digest('hex');
const shippingSettings = async (): Promise<{ standardShippingRate?: number; expressShippingRate?: number; freeStandardShippingThreshold?: number; codCheckoutEnabled?: boolean; codFee?: number }> => {
  const settings = await SiteSettingsModel.findOne({ singletonKey: 'global' }).select('standardShippingRate expressShippingRate freeStandardShippingThreshold codCheckoutEnabled codFee').lean();
  return settings ?? {};
};
const orderNumber = (): string => `CR-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
const orderStatusTransitions: Record<string, string[]> = {
  pending: ['confirmed', 'cancelled'],
  placed: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: [],
  delivered: ['returned'],
  returned: [],
  cancelled: []
};
const customerCancellationReasons = {
  changed_mind: 'Changed my mind',
  wrong_item: 'Ordered the wrong size or item',
  delivery_too_slow: 'Delivery timing no longer works',
  found_better_option: 'Found a better alternative',
  other: 'Other reason'
} as const;
type CustomerCancellationReasonCode = keyof typeof customerCancellationReasons;
type CustomerCancellationInput = { reasonCode: CustomerCancellationReasonCode; details?: string };
const customerCancellableStatuses = new Set(['pending', 'placed', 'confirmed', 'processing']);
const normalizeOrderRead = (order: unknown): unknown => {
  if (!order || typeof order !== 'object') return order;
  const view = order as { orderStatus?: string; amountDue?: number };
  return view.orderStatus === 'cancelled' && view.amountDue !== 0 ? { ...order, amountDue: 0 } : order;
};
const providerNames = /fastrr|shiprocket/i;
const shopperNotes: Array<[RegExp, string]> = [[/^Waiting for Fastrr checkout/, 'Order received'], [/^Confirmed by Fastrr/, 'Order confirmed']];
const shopperNote = (note: string | undefined): string | undefined => note === undefined ? undefined
  : shopperNotes.find(([pattern]) => pattern.test(note))?.[1] ?? (providerNames.test(note) ? undefined : note);

/** A shopper sees their order, not how Cruisin and its checkout provider processed it. */
const shopperOrderRead = (order: unknown): unknown => {
  const read = normalizeOrderRead(order) as {
    paymentProvider?: string; fulfillmentStatus?: string; fastrrReview?: boolean;
    timeline?: Array<{ status: string; note?: string }>; cancellation?: { details?: string } | null;
  };
  if (read?.paymentProvider !== 'fastrr') return read;
  const { fastrrReview: _held, ...view } = read;
  return {
    ...view,
    fulfillmentStatus: view.fulfillmentStatus === 'logistics_error' ? 'unfulfilled' : view.fulfillmentStatus,
    timeline: (view.timeline ?? []).filter(entry => !entry.status.startsWith('fastrr_'))
      .map(entry => ({ ...entry, note: shopperNote(entry.note) })),
    cancellation: view.cancellation ? {
      ...view.cancellation,
      details: view.cancellation.details?.split(' — ').filter(part => !providerNames.test(part)).join(' — ') || undefined
    } : view.cancellation
  };
};
type OrderImageItem = { product: unknown; variant?: unknown; sku?: string; image?: string };
const hasOrderImage = (item: OrderImageItem): boolean => Boolean(item.image?.trim() && item.image !== '/product.webp');

async function withAdminOrderImages<T extends { items?: OrderImageItem[] }>(orders: T[]): Promise<T[]> {
  const missing = orders.flatMap(order => (order.items ?? []).filter(item => !hasOrderImage(item)));
  if (!missing.length) return orders;

  const productIds = [...new Set(missing.map(item => idString(item.product)).filter(id => Types.ObjectId.isValid(id)))];
  const products = await ProductModel.find({ _id: { $in: productIds } })
    .select('images variants._id variants.sku variants.color variants.images').lean();
  const byId = new Map(products.map(product => [idString(product._id), product]));
  return orders.map(order => ({
    ...order,
    items: order.items?.map(item => {
      if (hasOrderImage(item)) return item;
      const product = byId.get(idString(item.product));
      const variants = product?.variants ?? [];
      const variantId = idString(item.variant);
      const variant = (variantId ? variants.find(candidate => idString(candidate._id) === variantId) : undefined)
        ?? (item.sku ? variants.find(candidate => candidate.sku === item.sku) : undefined);
      const sharesProductImage = new Set(variants.map(candidate => candidate.color?.trim().toLowerCase())).size <= 1;
      const image = variant?.images?.[0]?.url || (sharesProductImage ? product?.images?.[0]?.url : undefined);
      return { ...item, image, imageSource: image ? 'catalogue' : undefined };
    })
  }));
}
type CancellationRefundOrder = {
  amountPaid: number;
  refundAmount?: number | null;
  refunds: Array<{ amount: number; status: string }>;
  cancellation?: { refundStatus: string; refundAmount: number } | null;
};
const reconcileCancellationRefundState = (order: CancellationRefundOrder): void => {
  if (!order.cancellation) return;
  const processed = money(order.refunds.filter((refund) => refund.status === 'processed').reduce((sum, refund) => sum + refund.amount, 0));
  const pending = order.refunds.some((refund) => ['created', 'pending'].includes(refund.status));
  const failed = order.refunds.some((refund) => refund.status === 'failed');
  order.cancellation.refundAmount = processed;
  if (order.amountPaid <= 0) order.cancellation.refundStatus = 'not_required';
  else if (processed >= order.amountPaid) order.cancellation.refundStatus = 'refunded';
  else if (pending) order.cancellation.refundStatus = 'pending';
  else if (processed > 0) order.cancellation.refundStatus = 'partially_refunded';
  else if (failed) order.cancellation.refundStatus = 'failed';
  else order.cancellation.refundStatus = 'required';
};
const webhookEntity = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && 'entity' in value && (value as { entity?: unknown }).entity && typeof (value as { entity?: unknown }).entity === 'object' ? (value as { entity: Record<string, unknown> }).entity : undefined;
const webhookAuditPayload = (payload: Record<string, unknown>): Record<string, unknown> => {
  const allowed = ['id', 'order_id', 'payment_id', 'amount', 'currency', 'status', 'method', 'captured', 'error_code', 'error_source', 'error_step', 'error_reason'];
  const select = (entity: Record<string, unknown> | undefined): Record<string, unknown> | undefined => entity ? Object.fromEntries(allowed.flatMap((key) => entity[key] === undefined ? [] : [[key, entity[key]]])) : undefined;
  return Object.fromEntries([
    ['payment', select(webhookEntity(payload.payment))],
    ['refund', select(webhookEntity(payload.refund))],
    ['order', select(webhookEntity(payload.order))]
  ].filter((entry) => entry[1] !== undefined));
};

const notifyOrderConfirmation = async (orderId: string): Promise<void> => {
  const order = await OrderModel.findById(orderId).lean();
  if (!order?.user) return;
  const user = await UserModel.findById(order.user).lean();
  // Shiprocket phone sign-ins get a placeholder address until the shopper adds a real email.
  if (!user?.email || user.email.endsWith('@phone.cruisin.local')) return;
  await sendEmail({ to: user.email, subject: 'Cruisin order confirmed', text: `Your Cruisin order ${order.orderNumber ?? orderId} is confirmed.`, html: `<p>Your Cruisin order <strong>${order.orderNumber ?? orderId}</strong> is confirmed.</p>` });
};

const prepareFulfillment = async (orderId: string): Promise<void> => {
  if(!(process.env.NODE_ENV==='test'&&mongoose.connection.readyState!==1)){const {FulfillmentService}=await import('./fulfillment.service.js');await FulfillmentService.ensureTask(orderId);}
  if (!logisticsConfig.enabled) return;
  try {
    await LogisticsService.ensureDraftForOrder(orderId);
    const order = await OrderModel.findById(orderId).select('paymentMode paymentProvider').lean();
    if (order?.paymentProvider === 'fastrr' && env.FASTRR_SHIPMENT_OWNER !== 'cruisin') return;
    const {PhysicalUnitModel}=await import('../models/physical-unit.model.js');if(await PhysicalUnitModel.exists({order:orderId}))return;
    if (shouldAutoCreateProviderOrder(order?.paymentMode)) {
      await LogisticsJobService.enqueue('create_order', { orderId }, `create-order:${orderId}`);
    }
  } catch (error) {
    logger.error('Order fulfillment could not be prepared', { orderId, error });
    await OrderModel.updateOne(
      { _id: orderId },
      {
        $set: { fulfillmentStatus: 'logistics_error' },
        $push: { timeline: { status: 'logistics_error', timestamp: new Date(), note: 'Payment is safe; shipping setup requires admin review' } }
      }
    );
    throw error;
  }
};

const sessionOptions = (session?: ClientSession): { session?: ClientSession } => session ? { session } : {};

export const reserveInventory = async (
  items: Array<{ product: unknown; variant: unknown; quantity: number; price: number; sku: string }>,
  session?: ClientSession,
  reference = 'checkout'
): Promise<void> => {
  const result = await ProductModel.bulkWrite(items.map((item) => ({
    updateOne: {
      filter: {
        _id: item.product,
        status: 'published',
        visibility: 'visible',
        isActive: true,
        isArchived: { $ne: true },
        variants: {
          $elemMatch: {
            _id: item.variant,
            enabled: { $ne: false },
            stock: { $gte: item.quantity },
            $or: [
              { priceOverride: item.price },
              { priceOverride: { $exists: false }, price: item.price },
              { priceOverride: null, price: item.price }
            ]
          }
        }
      },
      update: { $inc: { 'variants.$.stock': -item.quantity , 'variants.$.stockRevision': 1} }
    }
  })), { ordered: true, ...sessionOptions(session) });
  if (result.modifiedCount !== items.length) {
    throw new ApiError(409, 'Stock or price changed for an item in your bag; review your bag');
  }
  await reservePhysicalUnits(items, reference, session);
  await recordOrderStockMovement(items, -1, 'order_reservation', reference, session);
};

const reserveStock = async (orderId: string): Promise<void> => {
  const order = await OrderModel.findById(orderId);
  if (!order) throw new ApiError(404, 'Order not found');
  if (order.stockReserved) return;
  if(await ProductModel.exists({variants:{$elemMatch:{_id:{$in:order.items.map(i=>i.variant)},unitTracked:true}}})){
    await withMongoTransaction(async session=>{const current=await OrderModel.findOneAndUpdate({_id:orderId,stockReserved:false},{$set:{stockReserved:true}},{returnDocument:'after',session});if(!current)return true;await reserveInventory(current.items,session,orderId);return true;});return;
  }
  const reserved: Array<{ product: Types.ObjectId; variant: Types.ObjectId; quantity: number }> = [];
  try {
    for (const item of order.items) {
      const result = await ProductModel.updateOne({ _id: item.product, status: 'published', visibility: 'visible', isActive: true, isArchived: { $ne: true }, variants: { $elemMatch: { _id: item.variant, enabled: { $ne: false }, stock: { $gte: item.quantity } } } }, { $inc: { 'variants.$.stock': -item.quantity , 'variants.$.stockRevision': 1} });
      if (result.modifiedCount === 0) throw new ApiError(409, `Insufficient stock for ${item.sku}`);
      await recordOrderStockMovement([item], -1, 'late_order_reservation', orderId);
      reserved.push({ product: item.product as Types.ObjectId, variant: item.variant as Types.ObjectId, quantity: item.quantity });
    }
    order.stockReserved = true;
    await order.save();
  } catch (error) {
    await Promise.all(reserved.map((item) => ProductModel.updateOne({ _id: item.product, 'variants._id': item.variant }, { $inc: { 'variants.$.stock': item.quantity , 'variants.$.stockRevision': 1} })));
    await recordOrderStockMovement(reserved, 1, 'reservation_compensation', orderId);
    throw error;
  }
};

const restoreStock = async (order: { _id?: Types.ObjectId; stockReserved?: boolean; items: Array<{ product: Types.ObjectId; variant: Types.ObjectId; quantity: number }> }, session?: ClientSession): Promise<void> => {
  if (!order.stockReserved) return;
  await releasePhysicalUnits(String(order._id),session);
  const restored = await Promise.all(order.items.map((item) => ProductModel.updateOne({ _id: item.product, 'variants._id': item.variant }, { $inc: { 'variants.$.stock': item.quantity , 'variants.$.stockRevision': 1} }, sessionOptions(session))));
  if (restored.some((result) => result.modifiedCount !== 1)) {
    throw new ApiError(409, 'Reserved inventory could not be restored automatically');
  }
  await recordOrderStockMovement(order.items, 1, 'reservation_release', String(order._id ?? 'order'), session);
};

type PricedProduct = ProductDocument & { _id: Types.ObjectId };

const createPricedItems = (cartItems: Array<{ product: unknown; variant: unknown; quantity: number }>, products: PricedProduct[]) => {
  const byId = new Map(products.map((product) => [String(product._id), product]));
  const items = cartItems.map((cartItem) => {
    const productId = idString(cartItem.product);
    const variantId = idString(cartItem.variant);
    const product = byId.get(productId);
    if (!product || product.status !== 'published' || product.visibility !== 'visible' || !product.isActive || product.isArchived) throw new ApiError(409, 'A product in your bag is no longer available');
    const variant = product.variants.find((candidate) => String(candidate._id) === variantId);
    if (!variant || variant.enabled === false || variant.stock < cartItem.quantity) throw new ApiError(409, `Selected variant is unavailable for ${product.title}`);
    const unitCostBreakdown = {
      manufacturing: money(product.costBreakdown?.manufacturing ?? product.costPrice ?? 0),
      packaging: money(product.costBreakdown?.packaging ?? 0),
      marketing: money(product.costBreakdown?.marketing ?? 0),
      handling: money(product.costBreakdown?.handling ?? 0),
      other: money(product.costBreakdown?.other ?? 0)
    };
    const unitCostTotal = money(Object.values(unitCostBreakdown).reduce((sum, value) => sum + value, 0));
    const price = money(variant.priceOverride ?? variant.price);
    return { product: new Types.ObjectId(productId), variant: new Types.ObjectId(variantId), title: product.title, sku: variant.sku, productCode: product.productCode ?? '', hsn: product.hsnCode ?? '', hsnCode: product.hsnCode ?? '', gstPercent: PRODUCT_GST_RATE, mrp: price, size: variant.size, color: variant.color, quantity: cartItem.quantity, price, unitCostBreakdown, unitCostTotal, image: variant.images[0]?.url ?? product.images[0]?.url ?? '/product.webp' };
  });
  const bundleProducts: BundleDiscountProduct[] = products.map((product) => ({
    id: String(product._id),
    recommendedProductIds: (product.recommendedProducts ?? []).map((id) => idString(id)).filter(Boolean),
    strategy: product.completeTheFit?.strategy,
    bundleDiscount: product.completeTheFit?.bundleDiscount ?? undefined
  }));
  const quoteLines: PricedCartLine[] = cartItems.map((cartItem) => {
    const productId = idString(cartItem.product);
    const variantId = idString(cartItem.variant);
    const product = byId.get(productId);
    const variant = product?.variants.find((candidate) => String(candidate._id) === variantId);
    if (!product || !variant) throw new ApiError(409, 'A product in your bag is no longer available');
    return {
      productId,
      variantId,
      quantity: cartItem.quantity,
      price: money(variant.priceOverride ?? variant.price),
      packageLine: { product, variant, quantity: cartItem.quantity }
    };
  });
  return { items, bundleProducts, products, quoteLines };
};

const enforceCustomerCouponLimit = async (userId: string, coupon: { code: string; userUsageLimit?: number | null }): Promise<void> => {
  await assertCouponCustomerEligible(userId, coupon as never);
};

const existingCheckoutResult = <T extends {
  paymentMode?: string | null;
  paymentProvider?: string | null;
  razorpayOrderId?: string | null;
  stripePaymentIntentId?: string | null;
  paymentAttempts?: Array<{ providerOrderId?: string | null; amount: number; status: string }>;
}>(order: T): { order: T; payment: Record<string, unknown> | null; amountToPay: number; reused: true } => {
  const providerOrderId = order.razorpayOrderId ?? order.stripePaymentIntentId;
  const attempt = [...(order.paymentAttempts ?? [])].reverse().find((candidate) => candidate.providerOrderId === providerOrderId && candidate.status === 'created');
  return {
    order,
    payment: providerOrderId ? { id: providerOrderId, amount: attempt?.amount ?? 0, currency: 'INR', provider: order.paymentProvider } : null,
    amountToPay: attempt?.amount ?? 0,
    reused: true
  };
};

type ExistingCheckoutOrder = Parameters<typeof existingCheckoutResult>[0] & {
  checkoutRequestHash?: string | null;
  metaCheckoutEventId?: string | null;
  paymentStatus?: string | null;
};

const resolveExistingCheckout = async (
  userId: string,
  idempotencyKey: string,
  input: CheckoutInput,
  initial: ExistingCheckoutOrder
): Promise<ReturnType<typeof existingCheckoutResult>> => {
  if (initial.paymentProvider === 'fastrr') throw new ApiError(409, 'Finish your open checkout to check this payment.');
  validateExistingAttempt(initial, input);
  if (initial.paymentMode !== 'cod' && ['failed', 'cancelled'].includes(initial.paymentStatus ?? '')) {
    throw terminalCheckoutAttemptError('The previous payment session did not start. Retry checkout to create a new attempt.');
  }
  if (initial.paymentMode === 'cod' || initial.razorpayOrderId || initial.stripePaymentIntentId) return existingCheckoutResult(initial);

  // A duplicate request can observe the committed local order while the first
  // request is still waiting for Razorpay/Stripe. Reuse that in-flight attempt
  // instead of creating another provider order or returning a broken null
  // payment response. The bounded poll is used only for duplicate submissions.
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const current = await OrderModel.findOne({ user: userId, checkoutIdempotencyKey: idempotencyKey });
    if (!current) break;
    validateExistingAttempt(current, input);
    if (current.razorpayOrderId || current.stripePaymentIntentId) return existingCheckoutResult(current);
    if (['failed', 'cancelled'].includes(current.paymentStatus)) {
      throw terminalCheckoutAttemptError('The previous payment session did not start. Retry checkout to create a new attempt.');
    }
  }
  throw new ApiError(409, 'Your secure payment session is still being prepared. Retry shortly with the same checkout attempt.');
};

const duplicateKey = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && (error as { code?: number }).code === 11000;
const terminalCheckoutAttemptError = (message: string, statusCode = 409): ApiError => new ApiError(
  statusCode,
  message,
  [],
  true,
  { retryWithNewAttempt: true }
);

type MutablePaymentAttempt = { providerOrderId?: string | null; providerPaymentId?: string | null; amount: number; status: string; method?: string | null; errorDescription?: string | null };
type MutablePaymentOrder = { razorpayOrderId?: string | null; stripePaymentIntentId?: string | null; paymentAttempts: MutablePaymentAttempt[] };

const reconcilePaymentAttempt = (order: MutablePaymentOrder, paymentId: string, amount: number, status: 'authorized' | 'captured', method?: string, errorDescription?: string): boolean => {
  const providerOrderId = order.razorpayOrderId ?? order.stripePaymentIntentId;
  const attempts = order.paymentAttempts;
  const capturedIndex = attempts.findIndex((attempt) => attempt.providerOrderId === providerOrderId && attempt.providerPaymentId === paymentId);
  const placeholderIndex = attempts.findIndex((attempt) => attempt.providerOrderId === providerOrderId && !attempt.providerPaymentId);
  let target = capturedIndex >= 0 ? attempts[capturedIndex] : placeholderIndex >= 0 ? attempts[placeholderIndex] : undefined;
  let changed = false;

  // Older orders recorded `created` and `captured` as two rows for one provider
  // attempt. Fold only that empty-payment placeholder into the matching payment;
  // distinct failed/retried provider payment IDs remain separate attempts.
  if (capturedIndex >= 0 && placeholderIndex >= 0 && capturedIndex !== placeholderIndex) {
    target = attempts[placeholderIndex];
    Object.assign(target, attempts[capturedIndex]);
    attempts.splice(capturedIndex, 1);
    changed = true;
  }
  if (!target) {
    target = { providerOrderId, amount, status };
    attempts.push(target);
    changed = true;
  }
  const next = { providerOrderId, providerPaymentId: paymentId, amount, status, method, errorDescription };
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue;
    const field = key as keyof MutablePaymentAttempt;
    if (target[field] !== value) {
      (target as Record<string, unknown>)[key] = value;
      changed = true;
    }
  }
  return changed;
};

// A cart can outlive a product import or catalogue deletion. Remove only references
// to products that no longer exist, then require the customer to review before an
// order can be created. This keeps an abandoned cart from blocking valid items.
const priceCart = async (cart: { _id: unknown; version?: number | null; items: Array<{ product: unknown; variant: unknown; quantity: number }> }) => {
  const productIds = [...new Set(cart.items.map((item) => idString(item.product)).filter((id) => Types.ObjectId.isValid(id)))];
  const products = await ProductModel.find({ _id: { $in: productIds } }).lean() as unknown as PricedProduct[];
  const existingIds = new Set(products.map((product) => String(product._id)));
  const removedProductIds = productIds.filter((id) => !existingIds.has(id));
  if (removedProductIds.length > 0) {
    await CartModel.updateOne(
      { _id: cart._id, ...cartVersionFilter(cart.version ?? 0) },
      {
        $pull: { items: { product: { $in: removedProductIds.map((id) => new Types.ObjectId(id)) } } },
        $set: { couponDiscount: 0, couponFreeShipping: false, couponEligibleSubtotal: 0 },
        $unset: { couponCode: 1 },
        $inc: { version: 1 }
      }
    );
    throw new ApiError(409, 'Some items are no longer available and were removed from your bag');
  }
  return createPricedItems(cart.items, products);
};

const rememberCheckoutAddress = async (userId: string, address: AddressInput): Promise<void> => {
  try {
    await AddressBookService.saveCheckoutAddress(userId, address);
  } catch (error) {
    logger.error('Checkout address could not be added to the customer address book', { userId, error });
  }
};

const synchronizeCheckoutCustomer = async (userId: string, address: AddressInput): Promise<void> => {
  const checkoutName = typeof address.fullName === 'string' ? address.fullName.trim().replace(/\s+/g, ' ') : '';
  if (!checkoutName) return;
  try {
    await UserModel.updateOne(
      { _id: userId, $or: [{ name: 'Cruisin Member' }, { name: /^\s*$/ }] },
      { $set: { name: checkoutName } },
      { runValidators: true }
    );
  } catch (error) {
    logger.error('Checkout profile name could not be synchronized', { userId, error });
  }
};

const rememberCheckoutCustomer = async (userId: string, address: AddressInput): Promise<void> => {
  await Promise.all([rememberCheckoutAddress(userId, address), synchronizeCheckoutCustomer(userId, address)]);
};

type HostedFastrrInput = Pick<CheckoutInput, 'expectedCartVersion' | 'couponCode' | 'idempotencyKey' | 'metaEventId' | 'metaAttribution'>;

// Online orders are for personal use. The limits also stop one person from taking a size out of stock.
const maxUnitsPerSize = 5;
const maxUnitsPerOrder = 20;
type Units = Array<{ variant: unknown; quantity: number }>;

const exceededUnitLimit = (lines: Units): 'size' | 'order' | undefined => {
  const bySize = new Map<string, number>();
  for (const line of lines) bySize.set(String(line.variant), (bySize.get(String(line.variant)) ?? 0) + line.quantity);
  if ([...bySize.values()].some((units) => units > maxUnitsPerSize)) return 'size';
  return lines.reduce((sum, line) => sum + line.quantity, 0) > maxUnitsPerOrder ? 'order' : undefined;
};

const assertWithinOrderLimits = (lines: Units): void => {
  const exceeded = exceededUnitLimit(lines);
  if (exceeded === 'size') throw new ApiError(409, `You can order up to ${maxUnitsPerSize} of each size. Reduce the quantity to continue.`);
  if (exceeded === 'order') throw new ApiError(409, `You can order up to ${maxUnitsPerOrder} items at a time. Remove some to continue.`);
};

/** Makes one visitor's signed-out checkouts take stock one at a time, so parallel requests are all counted. */
const lockVisitorHolds = async (visitorHash: string): Promise<() => Promise<unknown>> => {
  const key = 'fastrr-hold:' + visitorHash;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await redis.setIfAbsent(key, '1', 15)) return () => redis.del(key);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new ApiError(429, 'Checkout is busy. Please try again in a moment.');
};

/** A signed-out visitor cannot get past the limits by opening more checkouts. */
const assertVisitorHoldsWithinLimits = async (visitorHash: string, sessionId: string, items: Units): Promise<void> => {
  const open = await OrderModel.find({
    checkoutVisitorHash: visitorHash, fastrrGuestSessionId: { $ne: sessionId }, paymentProvider: 'fastrr',
    orderStatus: 'pending', fastrrReview: { $ne: true }, paymentStatus: { $in: ['pending', 'authorized'] }, stockReserved: true
  }).select('items.variant items.quantity').lean();
  if (open.length && exceededUnitLimit([...items, ...open.flatMap((order) => order.items as unknown as Units)])) {
    throw new ApiError(429, 'Other checkouts from your connection are still open. Finish one of them, or try again in a few minutes.');
  }
};

const prepareCheckoutBag = async (userId: string, input: HostedFastrrInput, guestSessionId?: string) => {
  const cart = await recordPerformanceStage('cart.load', () => CartModel.findOne(guestSessionId ? { sessionId: guestSessionId, user: null } : { user: userId }).lean());
  if (!cart?.items.length) throw new ApiError(400, 'Cart is empty');
  enforceCartVersion(cart, input.expectedCartVersion);
  const requestedCouponCode = (input.couponCode ?? cart.couponCode)?.toUpperCase();
  const [pricedCart, coupon, settings] = await Promise.all([
    recordPerformanceStage('product.load', () => priceCart(cart)),
    requestedCouponCode ? recordPerformanceStage('coupon.load', () => CouponModel.findOne({ code: requestedCouponCode, isActive: true })) : Promise.resolve(null),
    recordPerformanceStage('settings.load', () => shippingSettings())
  ]);
  if (requestedCouponCode && !coupon) throw new ApiError(409, 'Coupon is no longer available');
  const items = pricedCart.items;
  assertWithinOrderLimits(items);
  const subtotal = money(items.reduce((sum, item) => sum + item.price * item.quantity, 0));
  const couponResult = coupon ? await Promise.all([
    recordPerformanceStage('coupon.calculate', () => calculateCouponDiscount(coupon, items, pricedCart.products)),
    // A signed-out shopper's own limit is counted once Fastrr says who they are.
    guestSessionId ? Promise.resolve() : recordPerformanceStage('coupon.usage', () => enforceCustomerCouponLimit(userId, coupon))
  ]).then(([result]) => result) : null;
  const couponDiscount = money(couponResult?.discount ?? 0);
  const bundleSaving = recordPerformanceStage('bundle.calculate', () => calculateBundleDiscount(
    items.map((item) => ({ productId: String(item.product), quantity: item.quantity })),
    pricedCart.bundleProducts
  ));
  const bundleDiscount = money(bundleSaving.amount);
  const discount = money(Math.min(subtotal, couponDiscount + bundleDiscount));
  return { cart, pricedCart, items, coupon, couponResult, settings, subtotal, couponDiscount, bundleSaving, bundleDiscount, discount };
};

const prepareCheckout = async (userId: string, input: CheckoutInput, deliveryPaymentMode: 'prepaid' | 'cod') => {
  const bag = await prepareCheckoutBag(userId, input);
  const { cart, pricedCart, couponResult, subtotal, discount, settings } = bag;
  const requestedShippingMethod = input.shippingMethod ?? 'standard';
  const logisticsQuote = logisticsConfig.enabled ? await recordPerformanceStage('delivery.validate', () => LogisticsQuoteService.validate(userId, {
    quoteId: input.logisticsQuoteId,
    shippingMethod: requestedShippingMethod,
    paymentMode: deliveryPaymentMode,
    deliveryPostcode: String(input.shippingAddress.postalCode ?? ''),
    freeShipping: Boolean(couponResult?.freeShipping),
    authoritativeCart: { version: cart.version ?? 0, lines: pricedCart.quoteLines }
  })) : null;
  const shippingMethod = logisticsQuote?.shippingMethod ?? requestedShippingMethod;
  const shipping = logisticsQuote?.shippingCharge ?? (logisticsConfig.customerFreeShipping
    ? 0
    : calculateShippingRate(subtotal - discount, Boolean(couponResult?.freeShipping), shippingMethod, settings));
  return { ...bag, logisticsQuote, shippingMethod, shipping };
};

const cartVersionFilter = (version: number): Record<string, unknown> => version === 0
  ? { $or: [{ version: 0 }, { version: { $exists: false } }] }
  : { version };

const assertCartUnchangedInTransaction = async (cart: { _id: unknown; version?: number | null }, session?: ClientSession, userId?: string, fastrr = false): Promise<void> => {
  if (!session) return;
  if (userId) {
    // Serialize the reservation check across Fastrr and native checkout.
    const locked = await CartModel.updateOne({ _id: cart._id, ...cartVersionFilter(cart.version ?? 0) }, { $inc: { checkoutFence: 1 } }, { session });
    if (!locked.matchedCount) throw new ApiError(409, 'Your bag changed while checkout was being prepared');
    const pending = await OrderModel.exists({
      user: userId, paymentStatus: { $in: ['pending', 'authorized'] }, orderStatus: 'pending',
      stockReserved: true, fastrrReview: { $ne: true }, ...(fastrr ? {} : { paymentProvider: 'fastrr' })
    }).session(session);
    if (pending) throw new ApiError(409, 'You have a checkout in progress. Check its status before starting another.');
    return;
  }
  const query = CartModel.findOne({ _id: cart._id, ...cartVersionFilter(cart.version ?? 0) }).select('_id');
  query.session(session);
  if (!await query.lean()) throw new ApiError(409, 'Your bag changed while checkout was being prepared');
};

const createOrderRecord = async (data: Record<string, unknown>, session?: ClientSession) => {
  if (!session) return await OrderModel.create(data);
  const created = await OrderModel.create([data], { session });
  if (!created[0]) throw new ApiError(409, 'Order could not be created');
  return created[0];
};

const validateExistingAttempt = (order: { checkoutRequestHash?: string | null; metaCheckoutEventId?: string | null }, input: CheckoutInput): void => {
  if (order.checkoutRequestHash &&
      order.checkoutRequestHash !== checkoutRequestHash(input) &&
      order.checkoutRequestHash !== checkoutRequestHash(input, order.metaCheckoutEventId)) {
    throw new ApiError(409, 'This checkout attempt key was already used for different order details');
  }
};

const resumeFastrrAttempt = (order: Parameters<typeof fastrrSessionResponse>[0] &
  Parameters<typeof validateExistingAttempt>[0] & { logisticsQuoteId?: string | null }, input: CheckoutInput) => {
  // A refreshed delivery quote can have a new ID even when the customer's
  // selection is unchanged. Reuse the original quote and total for this session.
  validateExistingAttempt(order, { ...input, logisticsQuoteId: order.logisticsQuoteId ?? undefined });
  return fastrrSessionResponse(order);
};

const openFastrrCheckout = (owner: { user: string } | { fastrrGuestSessionId: string }) => OrderModel.findOne({
  ...owner, paymentProvider: 'fastrr', orderStatus: 'pending', fastrrReview: { $ne: true },
  paymentStatus: { $in: ['pending', 'authorized'] }, stockReserved: true
}).select(fastrrPrivateFields + ' +fastrrGuestClaimHash').sort({ createdAt: -1 });
const activeFastrrCheckout = (userId: string) => openFastrrCheckout({ user: userId });
const activeGuestFastrrCheckout = (sessionId: string) => openFastrrCheckout({ fastrrGuestSessionId: sessionId });
type OpenFastrrCheckout = NonNullable<Awaited<ReturnType<typeof activeFastrrCheckout>>>;
type FastrrSessionItems = Parameters<ReturnType<typeof createFastrrCheckoutClient>['createSession']>[0]['items'];

const resumeHostedFastrrCheckout = (
  order: OpenFastrrCheckout,
  cart: { _id: unknown; version?: number | null }
) => {
  const response = fastrrSessionResponse(order);
  // A different bag must never silently open a payable checkout for old items.
  return String(order.fastrrCartId) === String(cart._id) && order.checkoutCartVersion === (cart.version ?? 0)
    ? response : { ...response, token: undefined };
};

/** Fastrr reports no order and no payment that went, or may still go, through. */
const isUnpaidFastrrSession = (details: FastrrOrderDetails): boolean =>
  ['CREATED', 'INITIATED', 'FAILED'].includes(details.status) &&
  (details.payment_status == null || details.payment_status === 'Failed') &&
  (details.payments ?? []).every((payment) => /^failed$/i.test(payment.payment_status));

const isExpiredUnpaidFastrrSession = (order: OpenFastrrCheckout, details: FastrrOrderDetails, now: Date): boolean =>
  Boolean(order.fastrrSessionExpiresAt && order.fastrrSessionExpiresAt <= now) && isUnpaidFastrrSession(details);

const releaseActiveReservation = async (orderId: string, outcome: 'failed' | 'cancelled', note: string, providerOrderId?: string, onlyUnplaced = false): Promise<unknown | null> => withMongoTransaction(async (session) => {
  const query = OrderModel.findOne({ _id: orderId, stockReserved: true, amountPaid: 0, paymentStatus: { $in: ['pending', 'failed'] }, paymentSettlementStartedAt: { $exists: false }, ...(onlyUnplaced ? { orderStatus: 'pending' } : {}) });
  if (session) query.session(session);
  const order = await query;
  if (!order) {
    const current = OrderModel.findById(orderId);
    if (session) current.session(session);
    return await current;
  }
  await restoreStock(order as never, session);
  await releaseCouponRedemption(orderId, session);
  if (order.logisticsQuoteId) await LogisticsQuoteService.release(order.logisticsQuoteId, session);
  const cancellation = outcome === 'cancelled' ? { requestedBy: 'customer', reasonCode: 'payment_cancelled', reason: 'Payment cancelled at checkout', requestedAt: new Date(), cancelledAt: new Date(), refundStatus: 'not_required', refundAmount: 0 } : undefined;
  const paymentAttemptUpdate = providerOrderId ? { 'paymentAttempts.$[attempt].status': outcome } : {};
  return await OrderModel.findOneAndUpdate(
    { _id: orderId, stockReserved: true, amountPaid: 0, paymentStatus: { $in: ['pending', 'failed'] }, paymentSettlementStartedAt: { $exists: false } },
    {
      $set: {
        stockReserved: false,
        stockReservationReleasedAt: new Date(),
        paymentStatus: outcome,
        ...paymentAttemptUpdate,
        ...(outcome === 'cancelled' ? { orderStatus: 'cancelled', fulfillmentStatus: 'cancelled', amountDue: 0, cancellation } : {})
      },
      $unset: { stockReservationExpiresAt: 1 },
      $push: { timeline: { status: outcome === 'cancelled' ? 'payment_cancelled' : 'failed', timestamp: new Date(), note } }
    },
    { returnDocument: 'after', ...(providerOrderId ? { arrayFilters: [{ 'attempt.providerOrderId': providerOrderId, 'attempt.status': 'created' }] } : {}), ...sessionOptions(session) }
  );
});

/** Ends a checkout Fastrr reports as unpaid. It stays watched: a window left open could still take a payment. */
const abandonFastrrCheckout = async (orderId: string, note: string): Promise<boolean> => {
  const result = await releaseActiveReservation(orderId, 'cancelled', note, undefined, true) as { orderStatus?: string } | null;
  if (result?.orderStatus !== 'cancelled') return false;
  await OrderModel.updateOne({ _id: orderId, orderStatus: 'cancelled' }, { $set: { fastrrNextSyncAt: new Date(Date.now() + 60_000) }, $unset: { fastrrToken: 1 } });
  return true;
};

const cancelOrderWithCompensation = async (input: {
  orderId: string;
  filter: Record<string, unknown>;
  paymentStatus: string;
  cancellation: Record<string, unknown>;
  timelineNote: string;
}): Promise<unknown | null> => withMongoTransaction(async (session) => {
  const previous = await OrderModel.findOneAndUpdate(
    { _id: input.orderId, ...input.filter, paymentSettlementStartedAt: { $exists: false } },
    {
      $set: {
        orderStatus: 'cancelled',
        paymentStatus: input.paymentStatus,
        fulfillmentStatus: 'cancelled',
        amountDue: 0,
        stockReserved: false,
        cancellation: input.cancellation
      },
      $unset: { stockReservationExpiresAt: 1 },
      $push: { timeline: { status: 'cancelled', timestamp: new Date(), note: input.timelineNote } }
    },
    { returnDocument: 'before', ...sessionOptions(session) }
  );
  if (!previous) return null;
  await restoreStock(previous as never, session);
  await releaseCouponRedemption(input.orderId, session);
  if (previous.logisticsQuoteId) await LogisticsQuoteService.release(previous.logisticsQuoteId, session);
  // Shiprocket keeps its own copy of a booked order; without this a cancelled order could still ship.
  if (previous.fulfillmentStatus && previous.fulfillmentStatus !== 'unfulfilled') {
    await LogisticsJobService.enqueue('cancel_provider_order', { orderId: input.orderId }, `cancel-provider-order:${input.orderId}`, 8, { session });
  }
  const current = OrderModel.findById(input.orderId);
  if (session) current.session(session);
  return await current;
});

const expectedCaptureAmount = (order: {
  total: number; paymentMode?: string | null; razorpayOrderId?: string | null; stripePaymentIntentId?: string | null;
  paymentAttempts: Array<{ providerOrderId?: string | null; amount: number }>;
}): number => {
  if (order.paymentMode !== 'partial') return order.total;
  const providerOrderId = order.razorpayOrderId ?? order.stripePaymentIntentId;
  const attempt = [...order.paymentAttempts].reverse().find(candidate => candidate.providerOrderId === providerOrderId);
  return money(attempt?.amount ?? 0);
};

const completeOnlinePayment = async (orderId: string, paymentId: string, note: string, method?: string): Promise<unknown> => {
  const settlementStartedAt = new Date();
  const staleSettlement = new Date(settlementStartedAt.getTime() - 5 * 60_000);
  const order = await OrderModel.findOneAndUpdate(
    {
      _id: orderId,
      orderStatus: { $ne: 'cancelled' },
      paymentStatus: { $nin: ['paid', 'partially_paid', 'partially_refunded', 'refunded'] },
      $or: [{ paymentSettlementStartedAt: { $exists: false } }, { paymentSettlementStartedAt: { $lt: staleSettlement } }]
    },
    { $set: { paymentSettlementStartedAt: settlementStartedAt } },
    { returnDocument: 'after', ...(env.META_PIXEL_ID ? { projection: '+metaAttribution' } : {}) }
  );
  if (!order) {
    const current = await OrderModel.findById(orderId);
    if (!current) throw new ApiError(404, 'Order not found');
    if (['paid', 'partially_paid', 'partially_refunded', 'refunded'].includes(current.paymentStatus)) {
      const existingAttempt = [...current.paymentAttempts].reverse().find((attempt) => attempt.providerPaymentId === paymentId || (!attempt.providerPaymentId && attempt.providerOrderId === (current.razorpayOrderId ?? current.stripePaymentIntentId)));
      if (reconcilePaymentAttempt(current as unknown as MutablePaymentOrder, paymentId, existingAttempt?.amount ?? current.amountPaid, 'captured', existingAttempt?.method ?? undefined)) await current.save();
      return current;
    }
    if (current.orderStatus === 'cancelled') {
      const matchingAttempt = [...current.paymentAttempts].reverse().find((attempt) => attempt.providerOrderId === (current.razorpayOrderId ?? current.stripePaymentIntentId));
      const capturedAmount = current.paymentMode === 'partial' ? money(matchingAttempt?.amount ?? 0) : current.total;
      if (capturedAmount <= 0 || capturedAmount > current.total) throw new ApiError(409, 'Cancelled-order payment amount could not be reconciled');
      current.amountPaid = money(Math.min(current.total, current.amountPaid + capturedAmount));
      current.amountDue = 0;
      current.razorpayPaymentId = paymentId;
      current.paymentStatus = current.paymentMode === 'partial' ? 'partially_paid' : 'paid';
      reconcilePaymentAttempt(current as unknown as MutablePaymentOrder, paymentId, capturedAmount, 'captured', method);
      reconcileCancellationRefundState(current as unknown as CancellationRefundOrder);
      current.timeline.push({ status: 'refund_required', timestamp: new Date(), note: 'Payment captured after cancellation; admin refund required' });
      current.paymentSettlementStartedAt = undefined;
      await current.save();
      return current;
    }
    throw new ApiError(409, 'Payment settlement is already in progress');
  }
  const capturedAmount = expectedCaptureAmount(order);
  if (capturedAmount <= 0 || capturedAmount > order.total) {
    await OrderModel.updateOne({ _id: orderId, paymentSettlementStartedAt: settlementStartedAt }, { $unset: { paymentSettlementStartedAt: 1 } });
    throw new ApiError(409, 'Payment amount could not be reconciled');
  }
  const reconcileAmounts = (): void => {
    order.amountPaid = money(Math.min(order.total, order.amountPaid + capturedAmount));
    order.amountDue = money(Math.max(0, order.total - order.amountPaid));
  };
  try {
    await reserveStock(orderId);
  } catch (error) {
    reconcileAmounts();
    order.paymentStatus = 'authorized';
    order.razorpayPaymentId = paymentId;
    reconcilePaymentAttempt(order as unknown as MutablePaymentOrder, paymentId, capturedAmount, 'authorized', method, 'Payment received; stock requires manual resolution');
    order.timeline.push({ status: 'authorized', timestamp: new Date(), note: 'Payment received; inventory review required' });
    order.paymentSettlementStartedAt = undefined;
    await order.save();
    return order;
  }
  reconcileAmounts();
  order.razorpayPaymentId = paymentId;
  order.paymentStatus = order.paymentMode === 'partial' ? 'partially_paid' : 'paid';
  order.orderStatus = 'confirmed';
  const purchase = isMetaPurchaseConfirmed(order) ? metaPurchaseReceipt(orderId, order.metaAttribution) : undefined;
  if (purchase) {
    order.set('metaPurchase', purchase);
    order.metaPurchasePending = canQueueMeta() || undefined;
  }
  reconcilePaymentAttempt(order as unknown as MutablePaymentOrder, paymentId, capturedAmount, 'captured', method);
  order.timeline.push({ status: order.paymentStatus, timestamp: new Date(), note });
  order.paymentSettlementStartedAt = undefined;
  order.stockReservationExpiresAt = undefined;
  await withMongoTransaction(async (session) => {
    await confirmCouponRedemption(orderId, session);
    if (session) order.$session(session);
    await order.save(sessionOptions(session));
    const cartFilter: Record<string, unknown> = { user: order.user };
    if (typeof order.checkoutCartVersion === 'number') Object.assign(cartFilter, cartVersionFilter(order.checkoutCartVersion));
    await CartModel.deleteOne(cartFilter, sessionOptions(session));
    await LogisticsJobService.enqueue('order_created', { orderId }, `order-created:${orderId}`, 8, { session });
    if(!(env.NODE_ENV==='test'&&mongoose.connection.readyState!==1)){const {FulfillmentService}=await import('./fulfillment.service.js');await FulfillmentService.ensureTask(orderId,session);}
    return true;
  });
  return order;
};

export const OrderService = {
  async startFastrr(userId: string, input: CheckoutInput | HostedFastrrInput) {
    const quoted = 'shippingAddress' in input ? input : undefined;
    const hosted = !quoted;
    const hostedHash = crypto.createHash('sha256').update(JSON.stringify({
      source: 'fastrr', coupon: input.couponCode?.toUpperCase(), cart: input.expectedCartVersion
    })).digest('hex');
    const assertHostedAttempt = (storedHash?: string | null): void => {
      if (storedHash !== hostedHash) throw new ApiError(409, 'Your bag changed. Check the previous checkout before starting another.');
    };
    if (!canStartFastrrCheckout(userId)) throw new ApiError(404, 'Checkout is unavailable');
    if (quoted?.paymentMode === 'partial') throw new ApiError(400, 'Use regular checkout for an advance payment');
    const [existing, openCart, openCheckout] = await Promise.all([
      OrderModel.findOne({ user: userId, checkoutIdempotencyKey: input.idempotencyKey }).select(fastrrPrivateFields),
      hosted ? CartModel.findOne({ user: userId }).select('version') : null,
      hosted ? activeFastrrCheckout(userId) : null
    ]);
    if (existing) {
      if (existing.paymentProvider !== 'fastrr') throw new ApiError(409, 'This attempt belongs to regular checkout');
      if (quoted) return resumeFastrrAttempt(existing, quoted);
      assertHostedAttempt(existing.checkoutRequestHash);
      return fastrrSessionResponse(existing);
    }

    if (openCart) {
      enforceCartVersion(openCart, input.expectedCartVersion);
      if (openCheckout) {
        const resumed = await this.resumeOpenFastrrCheckout(openCheckout, openCart, () => activeFastrrCheckout(userId));
        if (resumed) return resumed;
      }
    }

    fastrrClient();
    const cod = quoted?.paymentMode === 'cod';
    const bag = quoted ? await prepareCheckout(userId, quoted, cod ? 'cod' : 'prepaid')
      : { ...await prepareCheckoutBag(userId, input), logisticsQuote: null, shippingMethod: 'standard' as const, shipping: 0 };
    const { cart, items, coupon, settings, subtotal, couponDiscount, bundleDiscount, bundleSaving, discount, logisticsQuote, shippingMethod, shipping } = bag;
    const testDiscount = fastrrTestDiscount(userId);
    if (testDiscount && (coupon || cod)) throw new ApiError(400, 'Remove the cart coupon and select online payment for the Fastrr test order');
    const appliedDiscount = testDiscount ? Math.round(Math.round(subtotal * 100) * 99 / 100) / 100 : discount;
    const couponCode = testDiscount ? 'TESTSRC' : coupon?.code;
    const codFee = cod ? money(settings.codFee ?? 49) : 0;
    const total = money(subtotal - appliedDiscount + shipping + codFee);
    if (total <= 0 || (cod && (!settings.codCheckoutEnabled || total > env.MAX_COD_ORDER_VALUE))) {
      throw new ApiError(400, 'This order is unavailable for the selected checkout method');
    }
    const variantIds = await FastrrCatalogService.checkoutVariantIds(items.map(item => String(item.variant)));
    const providerItems = items.map((item, i) => ({ variantId: variantIds[i]!, quantity: item.quantity }));
    const orderId = new Types.ObjectId();
    const firstCheck = new Date(Date.now() + fastrrGraceMs);
    try {
      await withMongoTransaction(async session => {
        await assertCartUnchangedInTransaction(cart, session, userId, true);
        await reserveInventory(items, session, String(orderId));
        if (coupon) await reserveCouponRedemption({ customerId: userId, coupon, orderId, status: 'reserved', session });
        await createOrderRecord({
          _id: orderId, orderNumber: orderNumber(), user: userId, items,
          checkoutIdempotencyKey: input.idempotencyKey, checkoutRequestHash: quoted ? checkoutRequestHash(quoted) : hostedHash,
          fastrrHostedDelivery: hosted || undefined,
          checkoutCartVersion: cart.version ?? 0, fastrrCartId: cart._id, fastrrVariantIds: variantIds, fastrrNextSyncAt: firstCheck,
          metaCheckoutEventId: input.metaEventId, metaAttribution: input.metaAttribution,
          shippingAddress: quoted?.shippingAddress, billingAddress: quoted?.billingAddress, shippingMethod,
          logisticsQuoteId: logisticsQuote?.quoteId, stockReserved: true, paymentProvider: 'fastrr',
          paymentMethod: cod ? 'cod' : 'fastrr', paymentMode: cod ? 'cod' : 'online',
          subtotal, discount: appliedDiscount, couponDiscount: testDiscount ? appliedDiscount : couponDiscount,
          bundleDiscount: testDiscount ? 0 : bundleDiscount, bundleDiscountLabel: testDiscount ? undefined : bundleSaving.label,
          tax: includedGstAmount(subtotal - appliedDiscount), shipping, codFee, total, amountPaid: 0, amountDue: total,
          couponCode,
          timeline: [{ status: 'pending', timestamp: new Date(), note: 'Waiting for Fastrr checkout' }]
        }, session);
        if (logisticsQuote) await LogisticsQuoteService.consume(logisticsQuote.quoteId, session);
        return true;
      });
    } catch (error) {
      const duplicate = await OrderModel.exists({ user: userId, checkoutIdempotencyKey: input.idempotencyKey, paymentProvider: 'fastrr' });
      if (duplicate && quoted) return await this.existingFastrrAttempt(userId, quoted);
      if (duplicate) {
        const existing = await OrderModel.findById(duplicate._id).select(fastrrPrivateFields);
        if (existing) {
          assertHostedAttempt(existing.checkoutRequestHash);
          return fastrrSessionResponse(existing);
        }
      }
      if (hosted) {
        const pending = await activeFastrrCheckout(userId);
        if (pending) return resumeHostedFastrrCheckout(pending, cart);
      }
      throw error;
    }
    return await this.openFastrrSession(orderId, providerItems, appliedDiscount, couponCode);
  },

  /** Keeps an open checkout usable, or settles it with Fastrr once it has expired or the bag has moved on. */
  async resumeOpenFastrrCheckout(
    pending: OpenFastrrCheckout,
    cart: { _id: unknown; version?: number | null },
    findActive: () => Promise<OpenFastrrCheckout | null>
  ) {
    const fastrrOrderId = pending.fastrrOrderId;
    const expired = Boolean(pending.fastrrSessionExpiresAt && pending.fastrrSessionExpiresAt <= new Date());
    // The shopper closed checkout and changed the bag. The old one must not keep them from paying for the new one.
    const replaced = String(pending.fastrrCartId) !== String(cart._id) || pending.checkoutCartVersion !== (cart.version ?? 0);
    const unsettled = pending.paymentStatus === 'pending' && !pending.fastrrReview;
    if (!fastrrOrderId || !unsettled || !(expired || replaced)) return resumeHostedFastrrCheckout(pending, cart);
    const details = await fastrrClient().fetchOrder(fastrrOrderId);
    if (!isUnpaidFastrrSession(details)) {
      await this.finalizeFastrr(String(pending._id), details);
      return { orderId: String(pending._id), state: 'pending' as const };
    }
    const released = await abandonFastrrCheckout(String(pending._id), expired
      ? 'Fastrr confirmed no payment after checkout expired'
      : 'Replaced by a new checkout after the bag changed; Fastrr confirmed no payment');
    if (!released || (await findActive())) return resumeHostedFastrrCheckout(pending, cart);
    return undefined;
  },

  /**
   * The shopper gives up on a checkout that has not confirmed. It ends only when Fastrr reports nothing paid;
   * otherwise the current status is returned and the checkout is left alone.
   */
  async cancelFastrrCheckout(owner: { userId: string } | { claim: string }, orderId: string): Promise<{ orderId: string; state: FastrrCheckoutState }> {
    const order = await OrderModel.findOne({
      _id: orderId, paymentProvider: 'fastrr',
      ...('userId' in owner ? { user: owner.userId } : { fastrrGuestClaimHash: claimHash(owner.claim) })
    }).select(fastrrPrivateFields);
    if (!order) throw new ApiError(404, 'Checkout not found');
    if (fastrrStatus(order).state !== 'pending') return fastrrStatus(order);
    const details = order.fastrrOrderId ? await fastrrClient().fetchOrder(order.fastrrOrderId) : undefined;
    if (details && !isUnpaidFastrrSession(details)) await this.finalizeFastrr(orderId, details);
    else await abandonFastrrCheckout(orderId, 'Shopper cancelled the checkout; Fastrr confirmed no payment');
    const current = await OrderModel.findById(orderId);
    return fastrrStatus(current ?? order);
  },

  /**
   * Opens Fastrr for a signed-out shopper, who verifies their phone once inside Fastrr. The browser gets a
   * one-time claim, kept in an httpOnly cookie, that signs it in after Fastrr confirms the order.
   */
  async startFastrrGuest(sessionId: string, claim: string | undefined, input: HostedFastrrInput, visitorIp?: string): Promise<{
    orderId: string; state: FastrrCheckoutState; token?: string; claim?: string;
  }> {
    if (!canStartFastrrGuestCheckout()) throw new ApiError(404, 'Checkout is unavailable');
    const heldClaim = claim ? claimHash(claim) : undefined;
    const ownedByThisBrowser = (order: { fastrrGuestClaimHash?: string | null }): boolean =>
      Boolean(heldClaim && order.fastrrGuestClaimHash === heldClaim);
    const hostedHash = crypto.createHash('sha256').update(JSON.stringify({ source: 'fastrr-guest', cart: input.expectedCartVersion })).digest('hex');
    const busy = 'This bag is already in checkout. Finish it there or try again in a few minutes.';

    // Independent reads go together: each one is a round trip to the database.
    const [existing, cart, pending] = await Promise.all([
      OrderModel.findOne({ fastrrGuestSessionId: sessionId, checkoutIdempotencyKey: input.idempotencyKey })
        .select(fastrrPrivateFields + ' +fastrrGuestClaimHash'),
      CartModel.findOne({ sessionId, user: null }).select('version'),
      activeGuestFastrrCheckout(sessionId)
    ]);
    if (existing) {
      if (!ownedByThisBrowser(existing)) throw new ApiError(409, busy);
      if (existing.checkoutRequestHash !== hostedHash) throw new ApiError(409, 'Your bag changed. Check the previous checkout before starting another.');
      return fastrrSessionResponse(existing);
    }
    if (!cart) throw new ApiError(400, 'Cart is empty');
    enforceCartVersion(cart, input.expectedCartVersion);
    if (pending) {
      // Only the browser that opened a checkout can reopen it or receive its token.
      if (!ownedByThisBrowser(pending)) throw new ApiError(409, busy);
      const resumed = await this.resumeOpenFastrrCheckout(pending, cart, () => activeGuestFastrrCheckout(sessionId));
      if (resumed) return resumed;
    }

    fastrrClient();
    const bag = await prepareCheckoutBag('', input, sessionId);
    const { items, coupon, subtotal, couponDiscount, bundleDiscount, bundleSaving, discount } = bag;
    const total = money(subtotal - discount);
    if (total <= 0) throw new ApiError(400, 'This order is unavailable for the selected checkout method');
    const variantIds = await FastrrCatalogService.checkoutVariantIds(items.map(item => String(item.variant)));
    const providerItems = items.map((item, i) => ({ variantId: variantIds[i]!, quantity: item.quantity }));
    const orderId = new Types.ObjectId();
    const newClaim = crypto.randomBytes(32).toString('base64url');
    const visitorHash = visitorIp ? sha256(visitorKey(visitorIp)) : undefined;
    const unlock = visitorHash ? await lockVisitorHolds(visitorHash) : undefined;
    try {
      if (visitorHash) await assertVisitorHoldsWithinLimits(visitorHash, sessionId, items);
      await withMongoTransaction(async session => {
        // One open checkout per guest bag, serialized on the bag itself.
        const locked = await CartModel.updateOne(
          { _id: bag.cart._id, sessionId, user: null, ...cartVersionFilter(bag.cart.version ?? 0) },
          { $inc: { checkoutFence: 1 } }, sessionOptions(session)
        );
        if (!locked.matchedCount) throw new ApiError(409, 'Your bag changed while checkout was being prepared');
        const open = OrderModel.exists({
          fastrrGuestSessionId: sessionId, paymentProvider: 'fastrr', orderStatus: 'pending', fastrrReview: { $ne: true },
          paymentStatus: { $in: ['pending', 'authorized'] }, stockReserved: true
        });
        if (session) open.session(session);
        if (await open) throw new ApiError(409, busy);
        await reserveInventory(items, session, String(orderId));
        await createOrderRecord({
          _id: orderId, orderNumber: orderNumber(), items,
          fastrrGuestSessionId: sessionId, fastrrGuestClaimHash: claimHash(newClaim), checkoutVisitorHash: visitorHash,
          checkoutIdempotencyKey: input.idempotencyKey, checkoutRequestHash: hostedHash, fastrrHostedDelivery: true,
          checkoutCartVersion: bag.cart.version ?? 0, fastrrCartId: bag.cart._id, fastrrVariantIds: variantIds,
          fastrrNextSyncAt: new Date(Date.now() + fastrrGraceMs),
          metaCheckoutEventId: input.metaEventId, metaAttribution: input.metaAttribution,
          shippingMethod: 'standard', stockReserved: true, paymentProvider: 'fastrr', paymentMethod: 'fastrr', paymentMode: 'online',
          subtotal, discount, couponDiscount, couponCode: coupon?.code, bundleDiscount, bundleDiscountLabel: bundleSaving.label,
          tax: includedGstAmount(subtotal - discount), shipping: 0, codFee: 0, total, amountPaid: 0, amountDue: total,
          timeline: [{ status: 'pending', timestamp: new Date(), note: 'Waiting for Fastrr checkout (signed out)' }]
        }, session);
        return true;
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (await OrderModel.exists({ fastrrGuestSessionId: sessionId, checkoutIdempotencyKey: input.idempotencyKey })) {
        throw new ApiError(409, busy);
      }
      throw error;
    } finally {
      await unlock?.();
    }
    return { ...await this.openFastrrSession(orderId, providerItems, discount, coupon?.code), claim: newClaim };
  },

  /**
   * Status of a signed-out Fastrr checkout for the browser holding its claim. Once Fastrr has reported the
   * order and it is linked to the phone Fastrr verified, the customer ID is returned once so that browser can
   * sign in. That includes an order held for review.
   */
  async claimFastrrGuest(orderId: string, claim: string): Promise<{ orderId: string; state: FastrrCheckoutState; customerId?: string }> {
    const order = await OrderModel.findOne({ _id: orderId, paymentProvider: 'fastrr', fastrrGuestClaimHash: claimHash(claim) })
      .select('+fastrrGuestClaimedAt');
    if (!order) throw new ApiError(404, 'Checkout not found');
    const status = fastrrStatus(order);
    if (status.state === 'pending') {
      await OrderModel.updateOne({
        _id: order._id, fastrrOrderId: { $exists: true }, orderStatus: 'pending', paymentStatus: 'pending',
        fastrrReview: { $ne: true }, updatedAt: { $lt: new Date(Date.now() - 20_000) }
      }, { $min: { fastrrNextSyncAt: new Date() } });
    }
    const createdAt = order.get('createdAt') as Date | undefined;
    if ((status.state !== 'confirmed' && status.state !== 'review') || !order.user || order.fastrrGuestClaimedAt ||
        !createdAt || createdAt.getTime() < Date.now() - fastrrGuestClaimWindowMs) return status;
    const claimed = await OrderModel.updateOne(
      { _id: order._id, user: order.user, fastrrGuestClaimedAt: { $exists: false } },
      { $set: { fastrrGuestClaimedAt: new Date() } }
    );
    return claimed.modifiedCount ? { ...status, customerId: String(order.user) } : status;
  },

  async openFastrrSession(orderId: Types.ObjectId, providerItems: FastrrSessionItems, appliedDiscount: number, couponCode?: string) {
    const client = fastrrClient();
    const redirect = new URL('/checkout/fastrr', env.CLIENT_URL);
    redirect.searchParams.set('order', String(orderId));
    try {
      const session = await client.createSession({
        items: providerItems, merchantReference: String(orderId), redirectUrl: redirect.toString(),
        discount: appliedDiscount > 0 ? { amount: appliedDiscount, couponCode: couponCode ?? 'CRUISINBUNDLE' } : undefined
      });
      const expires = new Date(session.expires_at);
      if (expires <= new Date()) throw new ApiError(502, 'Fastrr returned an expired checkout session');
      const stored = await OrderModel.updateOne({ _id: orderId, paymentStatus: 'pending', stockReserved: true }, {
        $set: {
          fastrrOrderId: session.data.order_id, fastrrToken: session.token,
          fastrrSessionExpiresAt: expires, fastrrNextSyncAt: new Date(Date.now() + 30_000)
        }
      });
      if (!stored.matchedCount) throw new ApiError(409, 'Checkout is no longer available');
      return { orderId: String(orderId), state: 'pending' as const, token: session.token };
    } catch {
      // No token has been returned to the customer yet.
      await releaseActiveReservation(String(orderId), 'cancelled', 'Fastrr checkout could not open; stock released');
      await OrderModel.updateOne({ _id: orderId }, { $unset: { fastrrNextSyncAt: 1, fastrrToken: 1 } });
      return { orderId: String(orderId), state: 'expired' as const, token: undefined };
    }
  },

  async existingFastrrAttempt(userId: string, input: CheckoutInput) {
    const order = await OrderModel.findOne({ user: userId, checkoutIdempotencyKey: input.idempotencyKey, paymentProvider: 'fastrr' }).select(fastrrPrivateFields);
    if (!order) throw new ApiError(404, 'Checkout not found');
    return resumeFastrrAttempt(order, input);
  },

  async fastrrOrderStatus(userId: string, orderId: string) {
    const order = await OrderModel.findOne({ _id: orderId, user: userId, paymentProvider: 'fastrr' });
    if (!order) throw new ApiError(404, 'Checkout not found');
    const status = fastrrStatus(order);
    if (status.state === 'pending') {
      await OrderModel.updateOne({
        _id: order._id, fastrrOrderId: { $exists: true }, orderStatus: 'pending', paymentStatus: 'pending',
        fastrrReview: { $ne: true }, updatedAt: { $lt: new Date(Date.now() - 20_000) }
      }, { $min: { fastrrNextSyncAt: new Date() } });
    }
    return status;
  },

  async queueFastrrVerification(providerOrderId: string) {
    await OrderModel.updateOne({
      fastrrOrderId: providerOrderId, paymentProvider: 'fastrr', orderStatus: { $in: ['pending', 'cancelled'] },
      fastrrReview: { $ne: true }, updatedAt: { $lt: new Date(Date.now() - 10_000) }
    }, { $min: { fastrrNextSyncAt: new Date() } });
  },

  async processFastrrCheckout(): Promise<boolean> {
    const now = new Date();
    const order = await OrderModel.findOneAndUpdate(
      { paymentProvider: 'fastrr', fastrrReview: { $ne: true }, fastrrNextSyncAt: { $lte: now } },
      { $set: { fastrrNextSyncAt: new Date(now.getTime() + 60_000) } },
      { sort: { fastrrNextSyncAt: 1 }, returnDocument: 'after' }
    ).select(fastrrPrivateFields);
    if (!order) return false;
    const id = String(order._id);
    if (!order.fastrrOrderId) {
      await releaseActiveReservation(id, 'cancelled', 'Fastrr checkout never opened; stock released');
      await OrderModel.updateOne({ _id: id }, { $unset: { fastrrNextSyncAt: 1 } });
      return true;
    }
    const details = await fastrrClient().fetchOrder(order.fastrrOrderId);
    if (details.status === 'SUCCESS' && !order.stockReserved && order.orderStatus === 'cancelled') {
      await this.flagFastrrReview(id, 'Fastrr confirmed an order after the reservation was released');
      return true;
    }
    if (order.orderStatus === 'cancelled') {
      const stillPayable = order.fastrrSessionExpiresAt && order.fastrrSessionExpiresAt > now;
      await OrderModel.updateOne({ _id: id, orderStatus: 'cancelled' }, stillPayable
        ? { $set: { fastrrNextSyncAt: new Date(now.getTime() + 10 * 60_000) } }
        : { $unset: { fastrrNextSyncAt: 1 } });
      return true;
    }
    await this.finalizeFastrr(id, details);
    if (isExpiredUnpaidFastrrSession(order, details, now)) {
      await releaseActiveReservation(id, 'cancelled', 'Fastrr checkout expired without an accepted order; stock released');
      await OrderModel.updateOne({ _id: id }, { $unset: { fastrrNextSyncAt: 1, fastrrToken: 1 } });
    }
    return true;
  },

  async recheckFastrr(orderId: string, adminId: string) {
    // Staff resolved the reason for review (e.g. a Fastrr setting); verify the order against Fastrr again.
    const order = await OrderModel.findOneAndUpdate({
      _id: orderId, paymentProvider: 'fastrr', fastrrReview: true, orderStatus: 'pending', stockReserved: true,
      fastrrOrderId: { $exists: true }
    }, {
      $unset: { fastrrReview: 1 },
      $set: { fastrrNextSyncAt: new Date(), fulfillmentStatus: 'unfulfilled' },
      $push: { timeline: { status: 'fastrr_recheck', timestamp: new Date(), note: 'Re-checking with Fastrr after admin review' } }
    }, { returnDocument: 'after' });
    if (!order) throw new ApiError(409, 'Only a pending Fastrr order in review can be re-checked');
    logger.info('Fastrr order re-check requested', { orderId, adminId });
    return normalizeOrderRead(order.toObject());
  },

  async flagFastrrReview(orderId: string, reason: string) {
    await OrderModel.updateOne({
      _id: orderId, paymentProvider: 'fastrr', orderStatus: { $in: ['pending', 'cancelled'] }, fastrrReview: { $ne: true }
    }, {
      $set: { fastrrReview: true, fulfillmentStatus: 'logistics_error' },
      $unset: { fastrrToken: 1, fastrrNextSyncAt: 1 },
      $push: { timeline: { status: 'fastrr_review', timestamp: new Date(), note: reason } }
    });
  },

  async finalizeFastrr(orderId: string, details: FastrrOrderDetails): Promise<void> {
    const outcome = await withMongoTransaction(async session => {
      const order = await OrderModel.findOne({
        _id: orderId, fastrrOrderId: details.order_id, paymentProvider: 'fastrr',
        paymentStatus: 'pending', orderStatus: 'pending', stockReserved: true, fastrrReview: { $ne: true }
      }).select(fastrrPrivateFields + ' +metaAttribution +fastrrGuestSessionId').session(session ?? null);
      if (!order) return { state: 'none' as const };
      const verified = verifyFastrrOrder(order, details);
      if (verified.state === 'pending') return verified;
      const guestSessionId = order.fastrrGuestSessionId ?? undefined;
      let newlyLinked: string | undefined;
      if (guestSessionId && !order.user) {
        // A signed-out order belongs to the phone Fastrr verified, even while it is held for review, so the
        // shopper can still be signed in. When that phone cannot be matched to one customer safely, only an
        // admin sees the order.
        const customerId = await fastrrCheckoutCustomer(details.phone, session);
        if (customerId) order.set('user', customerId);
        else order.timeline.push({ status: 'fastrr_unlinked', timestamp: new Date(), note: 'Not linked to a customer account: check the Fastrr phone' });
        newlyLinked = customerId;
      }
      if (verified.state === 'review') {
        // Staff and the shopper still need to see who ordered and what they chose.
        const addresses = order.fastrrHostedDelivery ? fastrrCheckoutAddresses(details) : undefined;
        if (addresses) {
          order.set('shippingAddress', addresses.shipping);
          order.set('billingAddress', addresses.billing);
        }
        if (order.fastrrHostedDelivery && details.payment_type === 'CASH_ON_DELIVERY') {
          order.paymentMode = 'cod';
          order.paymentMethod = 'cod';
        }
        await order.save(sessionOptions(session));
        await clearCheckedOutCart(order, session);
        const summary = fastrrCheckoutSummary(details);
        return { ...verified, reason: summary ? `${verified.reason}. Checkout: ${summary}` : verified.reason };
      }

      const cod = verified.state === 'cod';
      if (order.fastrrHostedDelivery) {
        const delivery = verified.delivery;
        await applyFastrrDiscount(order, delivery.discount, details.coupon_codes, session);
        order.shippingMethod = delivery.method;
        order.shipping = delivery.shipping;
        order.codFee = delivery.codFee;
        order.total = delivery.total;
        order.paymentMode = cod ? 'cod' : 'online';
        order.paymentMethod = cod ? 'cod' : 'fastrr';
      }
      const acceptedByStaff = order.timeline.some((entry) => entry.status === 'fastrr_recheck');
      const couponReuse = guestSessionId && !acceptedByStaff && (newlyLinked || !order.user)
        ? await countGuestCoupon(order, { customerId: newlyLinked, phone: fastrrVerifiedPhone(details.phone) }, session)
        : undefined;
      if (couponReuse) {
        // Nothing ships until staff decide. Re-checking the order with Fastrr accepts it.
        const summary = fastrrCheckoutSummary(details);
        order.set({ shippingAddress: verified.shipping, billingAddress: verified.billing, fastrrReview: true, fulfillmentStatus: 'logistics_error' });
        order.fastrrToken = undefined;
        order.fastrrNextSyncAt = undefined;
        order.timeline.push({ status: 'fastrr_review', timestamp: new Date(), note: couponReuse + (summary ? `. Checkout: ${summary}` : '') });
        await order.save(sessionOptions(session));
        await clearCheckedOutCart(order, session);
        return { state: 'held' as const };
      }
      order.paymentStatus = cod ? 'cod_pending' : 'paid';
      order.orderStatus = cod ? 'placed' : 'confirmed';
      order.amountPaid = cod ? 0 : order.total;
      order.amountDue = cod ? order.total : 0;
      order.set('shippingAddress', verified.shipping);
      order.set('billingAddress', verified.billing);
      order.fastrrToken = undefined;
      order.fastrrNextSyncAt = undefined;
      if (verified.state === 'paid') {
        order.paymentAttempts.push({
          providerOrderId: details.order_id, providerPaymentId: verified.transactionId,
          status: 'captured', amount: order.total, method: verified.method ?? undefined
        });
      }
      const purchase = metaPurchaseReceipt(orderId, order.metaAttribution);
      if (purchase) {
        order.set('metaPurchase', purchase);
        order.metaPurchasePending = canQueueMeta() || undefined;
        // Only consented orders have attribution; only the hash is kept, and it goes when the Purchase is queued.
        const emailHash = hashMetaEmail(details.email);
        if (emailHash) order.set('metaAttribution.emailHash', emailHash);
      }
      const summary = fastrrCheckoutSummary(details);
      order.timeline.push({ status: order.paymentStatus, timestamp: new Date(), note: 'Confirmed by Fastrr Order Details' + (summary ? `: ${summary}` : '') });
      await order.save(sessionOptions(session));
      await confirmCouponRedemption(orderId, session);
      await clearCheckedOutCart(order, session);
      await LogisticsJobService.enqueue('order_created', { orderId }, `order-created:${orderId}`, 8, { session });
      return { state: 'finalized' as const };
    });
    if (outcome.state === 'review') await this.flagFastrrReview(orderId, outcome.reason);
  },

  async processOrderCreatedOutbox(orderId: string): Promise<void> {
    const order = await OrderModel.findById(orderId).select('user shippingAddress confirmationEmailSentAt fulfillmentPreparedAt customerSnapshotSynchronizedAt paymentStatus orderStatus').lean();
    if (!order) return;
    if (!order.fulfillmentPreparedAt) {
      if (order.orderStatus !== 'cancelled') await prepareFulfillment(orderId);
      await OrderModel.updateOne({ _id: orderId, fulfillmentPreparedAt: { $exists: false } }, { $set: { fulfillmentPreparedAt: new Date() } });
    }
    if (!order.confirmationEmailSentAt) {
      await notifyOrderConfirmation(orderId);
      await OrderModel.updateOne({ _id: orderId, confirmationEmailSentAt: { $exists: false } }, { $set: { confirmationEmailSentAt: new Date() } });
    }
    if (!order.customerSnapshotSynchronizedAt && order.user && order.shippingAddress) {
      await rememberCheckoutCustomer(String(order.user), order.shippingAddress as AddressInput);
      await OrderModel.updateOne(
        { _id: orderId, customerSnapshotSynchronizedAt: { $exists: false } },
        { $set: { customerSnapshotSynchronizedAt: new Date() } }
      );
    }
    await InvoiceService.ensureForOrder(orderId);
  },

  async releaseExpiredReservation(orderId: string): Promise<void> {
    await withMongoTransaction(async (session) => {
      const query = OrderModel.findOne({
        _id: orderId,
        stockReserved: true,
        stockReservationExpiresAt: { $lte: new Date() },
        paymentStatus: { $in: ['pending', 'failed'] },
        amountPaid: 0,
        paymentSettlementStartedAt: { $exists: false }
      });
      if (session) query.session(session);
      const order = await query;
      if (!order) return;
      await restoreStock(order as never, session);
      await releaseCouponRedemption(orderId, session);
      if (order.logisticsQuoteId) await LogisticsQuoteService.release(order.logisticsQuoteId, session);
      await OrderModel.updateOne(
        {
          _id: orderId,
          stockReserved: true,
          amountPaid: 0,
          paymentSettlementStartedAt: { $exists: false }
        },
        {
          $set: { stockReserved: false, stockReservationReleasedAt: new Date(), paymentStatus: 'cancelled', orderStatus: 'cancelled', amountDue: 0 },
          $unset: { stockReservationExpiresAt: 1 },
          $push: { timeline: { status: 'reservation_expired', timestamp: new Date(), note: 'Unpaid inventory reservation expired and was released' } }
        },
        sessionOptions(session)
      );
    });
  },

  async checkout(userId: string, input: CheckoutInput): Promise<unknown> {
    if (!userId) throw new ApiError(401, 'Sign in is required to place an order');
    const mode = input.paymentMode ?? (input.paymentMethod === 'cod' ? 'cod' : 'online');
    if (mode === 'cod' || input.paymentMethod === 'cod') return this.createCodOrder(userId, input);
    const requestHash = checkoutRequestHash(input);
    const existing = await recordPerformanceStage('idempotency.load', () => OrderModel.findOne({ user: userId, checkoutIdempotencyKey: input.idempotencyKey }));
    if (existing) {
      return await resolveExistingCheckout(userId, input.idempotencyKey, input, existing);
    }
    if (fastrrCheckoutOnly() || canStartFastrrCheckout(userId)) throw new ApiError(409, 'Please continue through checkout');
    if (input.paymentMethod !== 'razorpay' && input.paymentMethod !== 'stripe') throw new ApiError(400, 'Unsupported payment method');
    if (mode === 'partial' && (!env.PARTIAL_PAYMENT_ENABLED || input.paymentMethod !== 'razorpay')) throw new ApiError(400, 'Partial payment is unavailable');
    const prepared = await prepareCheckout(userId, input, 'prepaid');
    const { cart, items, coupon, subtotal, couponDiscount, bundleSaving, bundleDiscount, discount, logisticsQuote, shippingMethod, shipping } = prepared;
    const tax = includedGstAmount(subtotal - discount);
    const total = money(subtotal - discount + shipping);
    if (mode === 'partial' && total < env.MIN_PARTIAL_PAYMENT_ORDER_VALUE) throw new ApiError(400, 'Order value is below the partial-payment minimum');
    const advance = mode === 'partial' ? money(Math.min(total, env.PARTIAL_PAYMENT_FIXED_AMOUNT ?? total * ((env.PARTIAL_PAYMENT_PERCENTAGE ?? 0) / 100))) : total;
    if (advance <= 0) throw new ApiError(400, 'Invalid partial-payment configuration');
    const orderId = new Types.ObjectId();
    const reservationExpiresAt = new Date(Date.now() + onlineReservationTtlMs);
    let order;
    try {
      order = await recordPerformanceStage('order.transaction', () => withMongoTransaction(async (session) => {
        await assertCartUnchangedInTransaction(cart, session, env.FASTRR_WEBHOOK_TOKEN ? userId : undefined);
        await recordPerformanceStage('stock.reserve', () => reserveInventory(items, session, String(orderId)));
        if (coupon) await recordPerformanceStage('coupon.reserve', () => reserveCouponRedemption({ customerId: userId, coupon, orderId, status: 'reserved', expiresAt: reservationExpiresAt, session }));
        const created = await createOrderRecord({ _id: orderId, orderNumber: orderNumber(), checkoutIdempotencyKey: input.idempotencyKey, checkoutRequestHash: requestHash, checkoutCartVersion: cart.version ?? 0, metaCheckoutEventId: input.metaEventId, metaAttribution: input.metaAttribution, user: userId, items, shippingAddress: input.shippingAddress, billingAddress: input.billingAddress, paymentMethod: input.paymentMethod, paymentMode: mode, shippingMethod, logisticsQuoteId: logisticsQuote?.quoteId, paymentProvider: input.paymentMethod, subtotal, tax, shipping, discount, couponDiscount, bundleDiscount, bundleDiscountLabel: bundleSaving.label, codFee: 0, total, amountPaid: 0, amountDue: total, couponCode: coupon?.code, stockReserved: true, stockReservationExpiresAt: reservationExpiresAt, timeline: [{ status: 'pending', timestamp: new Date(), note: [coupon ? `Coupon ${coupon.code}` : '', bundleSaving.label].filter(Boolean).join(' · ') || 'Order created' }] }, session);
        if (logisticsQuote) await LogisticsQuoteService.consume(logisticsQuote.quoteId, session);
        await LogisticsJobService.enqueue('release_payment_reservation', { orderId: String(orderId) }, `release-payment-reservation:${orderId}`, 8, { session, runAt: reservationExpiresAt });
        return created;
      }));
    } catch (error) {
      if (!duplicateKey(error)) throw error;
      const duplicate = await OrderModel.findOne({ user: userId, checkoutIdempotencyKey: input.idempotencyKey });
      if (!duplicate) throw error;
      return await resolveExistingCheckout(userId, input.idempotencyKey, input, duplicate);
    }
    try {
      const payment = await recordPerformanceStage('razorpay.create', () => PaymentService.getProvider(input.paymentMethod).createOrder(advance, 'INR', { localOrderId: String(order._id), orderNumber: order.orderNumber ?? String(order._id), paymentMode: mode }));
      if (input.paymentMethod === 'razorpay') order.razorpayOrderId = payment.id;
      else order.stripePaymentIntentId = payment.id;
      order.paymentAttempts.push({ providerOrderId: payment.id, amount: advance, status: 'created' });
      await order.save();
      return { order, payment, amountToPay: advance };
    } catch (error) {
      await withMongoTransaction(async (session) => {
        await restoreStock(order as never, session);
        if (coupon) await releaseCouponRedemption(String(order._id), session);
        if (logisticsQuote) await LogisticsQuoteService.release(logisticsQuote.quoteId, session);
        await OrderModel.updateOne({ _id: order._id, paymentStatus: 'pending' }, { $set: { paymentStatus: 'failed', stockReserved: false, stockReservationReleasedAt: new Date() }, $unset: { stockReservationExpiresAt: 1 }, $push: { timeline: { status: 'failed', timestamp: new Date(), note: 'Payment session could not be created; inventory was released' } } }, sessionOptions(session));
      });
      throw terminalCheckoutAttemptError(
        error instanceof ApiError ? error.message : 'Payment provider unavailable',
        error instanceof ApiError ? error.statusCode : 502
      );
    }
  },

  async createCodOrder(userId: string, input: CheckoutInput, assistedActorId?: string): Promise<unknown> {
    if (!userId) throw new ApiError(401, 'Sign in is required to place an order');
    const requestHash = checkoutRequestHash(input);
    const existing = await recordPerformanceStage('idempotency.load', () => OrderModel.findOne({ user: userId, checkoutIdempotencyKey: input.idempotencyKey }));
    if (existing) {
      if (existing.paymentProvider === 'fastrr') throw new ApiError(409, 'Finish your open checkout to check this payment.');
      validateExistingAttempt(existing, input);
      return existingCheckoutResult(existing);
    }
    if (!assistedActorId && (fastrrCheckoutOnly() || canStartFastrrCheckout(userId))) throw new ApiError(409, 'Please continue through checkout');
    const prepared = await prepareCheckout(userId, input, 'cod');
    const { cart, items, coupon, settings, subtotal, couponDiscount, bundleSaving, bundleDiscount, discount, logisticsQuote, shippingMethod, shipping } = prepared;
    if (settings.codCheckoutEnabled !== true) throw new ApiError(400, 'Cash on delivery is unavailable');
    const tax = includedGstAmount(subtotal - discount);
    const codFee = money(settings.codFee ?? 49);
    const total = money(subtotal - discount + shipping + codFee);
    if (total > env.MAX_COD_ORDER_VALUE) throw new ApiError(400, 'Cash on delivery is unavailable for this order value');
    const orderId = new Types.ObjectId();
    const attribution = assistedActorId ? undefined : input.metaAttribution;
    const purchase = metaPurchaseReceipt(String(orderId), attribution);
    let order;
    try {
      order = await recordPerformanceStage('order.transaction', () => withMongoTransaction(async (session) => {
        await assertCartUnchangedInTransaction(cart, session, env.FASTRR_WEBHOOK_TOKEN ? userId : undefined);
        await recordPerformanceStage('stock.reserve', () => reserveInventory(items, session, String(orderId)));
        if (coupon) await recordPerformanceStage('coupon.reserve', () => reserveCouponRedemption({ customerId: userId, coupon, orderId, status: 'confirmed', session }));
        const created = await createOrderRecord({ _id: orderId, orderNumber: orderNumber(), checkoutIdempotencyKey: input.idempotencyKey, checkoutRequestHash: requestHash, checkoutCartVersion: cart.version ?? 0, metaCheckoutEventId: input.metaEventId, metaAttribution: attribution, metaPurchase: purchase, metaPurchasePending: purchase && canQueueMeta() ? true : undefined, user: userId, items, shippingAddress: input.shippingAddress, billingAddress: input.billingAddress, paymentMethod: 'cod', paymentMode: 'cod', shippingMethod, logisticsQuoteId: logisticsQuote?.quoteId, paymentProvider: 'cod', paymentStatus: 'cod_pending', orderStatus: 'placed', subtotal, tax, shipping, discount, couponDiscount, bundleDiscount, bundleDiscountLabel: bundleSaving.label, codFee, total, amountPaid: 0, amountDue: total, couponCode: coupon?.code, stockReserved: true, timeline: [{ status: 'placed', timestamp: new Date(), note: [assistedActorId ? 'COD order placed by staff on behalf of the customer' : 'COD order placed; payment due on delivery', bundleSaving.label].filter(Boolean).join(' · ') }] }, session);
        if (assistedActorId) {
          await SecurityEventModel.create([{ user: userId, type: 'assisted_order_placed', metadata: { actorId: assistedActorId, orderId: String(orderId) } }], sessionOptions(session));
        }
        if (logisticsQuote) await LogisticsQuoteService.consume(logisticsQuote.quoteId, session);
        const deleted = await CartModel.deleteOne({ _id: cart._id, ...cartVersionFilter(cart.version ?? 0) }, sessionOptions(session));
        if (session && deleted.deletedCount !== 1) throw new ApiError(409, 'Your bag changed while checkout was being finalized');
        await LogisticsJobService.enqueue('order_created', { orderId: String(orderId) }, `order-created:${orderId}`, 8, { session });
        if(!(env.NODE_ENV==='test'&&mongoose.connection.readyState!==1)){const {FulfillmentService}=await import('./fulfillment.service.js');await FulfillmentService.ensureTask(String(orderId),session);}
        return created;
      }));
    } catch (error) {
      if (!duplicateKey(error)) throw error;
      const duplicate = await OrderModel.findOne({ user: userId, checkoutIdempotencyKey: input.idempotencyKey });
      if (!duplicate) throw error;
      validateExistingAttempt(duplicate, input);
      return existingCheckoutResult(duplicate);
    }
    return { order, payment: null, amountToPay: 0 };
  },

  async verifyPayment(method: PaymentMethod, payload: Record<string, unknown>, userId: string): Promise<{ verified: boolean; order?: unknown }> {
    if (!userId) throw new ApiError(401, 'Sign in is required to verify a payment');
    if (method === 'cod') throw new ApiError(400, 'COD payments cannot be verified online');
    const verified = await PaymentService.getProvider(method).verifyPayment(payload);
    if (!verified) return { verified: false };
    const providerOrderId = typeof payload.razorpay_order_id === 'string' ? payload.razorpay_order_id : undefined;
    const paymentId = typeof payload.razorpay_payment_id === 'string' ? payload.razorpay_payment_id : typeof payload.paymentIntentId === 'string' ? payload.paymentIntentId : '';
    const order = await OrderModel.findOne(providerOrderId ? { razorpayOrderId: providerOrderId } : { stripePaymentIntentId: paymentId });
    if (!order) throw new ApiError(404, 'Order not found for payment');
    if (String(order.user) !== userId) throw new ApiError(403, 'Order access denied');
    if (method === 'razorpay' && (env.PAYMENT_MODE === 'live' || env.APP_ENV === 'staging') &&
        !['paid', 'partially_paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus) &&
        !await PaymentService.hasCapturedRazorpayPayment(order.razorpayOrderId ?? '', paymentId, expectedCaptureAmount(order))) {
      return { verified: false };
    }
    const settled = await completeOnlinePayment(String(order._id), paymentId, 'Payment verified');
    return { verified: true, order: settled };
  },

  async markPaymentStatus(providerOrderId: string, status: 'paid' | 'failed' | 'authorized', details: { paymentId?: string; method?: string; event?: string } = {}): Promise<unknown | null> {
    const order = await OrderModel.findOne({ $or: [{ razorpayOrderId: providerOrderId }, { stripePaymentIntentId: providerOrderId }] });
    if (!order) return null;
    if (status === 'paid') return completeOnlinePayment(String(order._id), details.paymentId ?? order.razorpayPaymentId ?? providerOrderId, details.event ?? 'Webhook payment confirmed', details.method);
    if (status === 'authorized' && order.paymentStatus === 'pending') {
      order.paymentStatus = 'authorized';
      order.timeline.push({ status: 'authorized', timestamp: new Date(), note: details.event ?? 'Payment authorized' });
    } else if (status === 'failed' && !['paid', 'partially_paid', 'failed'].includes(order.paymentStatus)) {
      // Keep payment-attempt state, coupon release, quote release and stock
      // restoration in the same transaction. Persisting `failed` first could
      // strand reserved inventory if compensation subsequently failed.
      return await releaseActiveReservation(String(order._id), 'failed', details.event ?? 'Payment failed; inventory was released', providerOrderId);
    }
    await order.save();
    return order;
  },

  async reportPaymentFailure(orderId: string, userId: string, providerOrderId: string): Promise<unknown> {
    if (!userId) throw new ApiError(401, 'Sign in is required to update a payment');
    const order = await OrderModel.findOne({ _id: orderId, user: userId });
    if (!order) throw new ApiError(404, 'Order not found');
    if (!order.razorpayOrderId || order.razorpayOrderId !== providerOrderId) throw new ApiError(409, 'Payment session does not match this order');
    if (['paid', 'partially_paid', 'authorized'].includes(order.paymentStatus)) throw new ApiError(409, 'A received payment cannot be marked failed');
    if (order.paymentStatus === 'failed' && !order.stockReserved) return order;
    return await releaseActiveReservation(orderId, 'failed', 'Razorpay reported that the payment attempt failed; inventory was released', providerOrderId) ?? order;
  },

  async reportPaymentCancellation(orderId: string, userId: string, providerOrderId: string): Promise<unknown> {
    if (!userId) throw new ApiError(401, 'Sign in is required to update a payment');
    const order = await OrderModel.findOne({ _id: orderId, user: userId });
    if (!order) throw new ApiError(404, 'Order not found');
    if (!order.razorpayOrderId || order.razorpayOrderId !== providerOrderId) throw new ApiError(409, 'Payment session does not match this order');
    if (order.paymentStatus === 'cancelled' && order.orderStatus === 'cancelled') return order;
    if (['paid', 'partially_paid', 'authorized'].includes(order.paymentStatus) || order.paymentSettlementStartedAt) throw new ApiError(409, 'A received payment cannot be cancelled');
    if (order.paymentStatus !== 'pending' || order.orderStatus !== 'pending' || order.amountPaid > 0) throw new ApiError(409, 'Only an unpaid pending order can be cancelled from checkout');
    if (order.stockReserved) {
      const released = await releaseActiveReservation(orderId, 'cancelled', 'Customer closed the Razorpay payment window; inventory was released and no payment was collected', providerOrderId);
      if (released) return released;
    }
    const cancelledAt = new Date();
    const cancellation = { requestedBy: 'customer', reasonCode: 'payment_cancelled', reason: 'Payment cancelled at checkout', requestedAt: cancelledAt, cancelledAt, refundStatus: 'not_required', refundAmount: 0 };
    const cancelled = await OrderModel.findOneAndUpdate(
      { _id: orderId, user: userId, razorpayOrderId: providerOrderId, paymentStatus: 'pending', orderStatus: 'pending', amountPaid: 0, stockReserved: { $ne: true }, paymentSettlementStartedAt: { $exists: false } },
      { $set: { paymentStatus: 'cancelled', orderStatus: 'cancelled', fulfillmentStatus: 'cancelled', amountDue: 0, stockReserved: false, cancellation, 'paymentAttempts.$[attempt].status': 'cancelled' }, $push: { timeline: { status: 'payment_cancelled', timestamp: cancelledAt, note: 'Customer closed the Razorpay payment window; no payment was collected' } } },
      { returnDocument: 'after', arrayFilters: [{ 'attempt.providerOrderId': providerOrderId, 'attempt.status': 'created' }] }
    );
    if (cancelled) return cancelled;
    const current = await OrderModel.findById(orderId);
    if (current?.paymentStatus === 'cancelled' && current.orderStatus === 'cancelled') return current;
    if (current?.paymentSettlementStartedAt || (current && ['paid', 'partially_paid', 'authorized'].includes(current.paymentStatus))) throw new ApiError(409, 'Payment is being finalized and cannot be cancelled');
    throw new ApiError(409, 'Order status changed; refresh and try again');
  },

  async processRazorpayWebhook(eventId: string, eventType: string, payload: Record<string, unknown>): Promise<boolean> {
    try { await PaymentWebhookEventModel.create({ provider: 'razorpay', eventId, eventType, payload: webhookAuditPayload(payload) }); } catch (error: unknown) { if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: number }).code === 11000) return false; throw error; }
    const payment = payload.payment && typeof payload.payment === 'object' && 'entity' in payload.payment ? (payload.payment as { entity?: Record<string, unknown> }).entity : undefined;
    const refund = payload.refund && typeof payload.refund === 'object' && 'entity' in payload.refund ? (payload.refund as { entity?: Record<string, unknown> }).entity : undefined;
    const providerOrderId = typeof payment?.order_id === 'string' ? payment.order_id : typeof payload.order === 'object' && payload.order && 'entity' in payload.order ? String((payload.order as { entity?: { id?: string } }).entity?.id ?? '') : '';
    if (eventType === 'payment.authorized' && providerOrderId) await this.markPaymentStatus(providerOrderId, 'authorized', { paymentId: typeof payment?.id === 'string' ? payment.id : undefined, method: typeof payment?.method === 'string' ? payment.method : undefined, event: 'Razorpay payment authorized' });
    if ((eventType === 'payment.captured' || eventType === 'order.paid') && providerOrderId) await this.markPaymentStatus(providerOrderId, 'paid', { paymentId: typeof payment?.id === 'string' ? payment.id : undefined, method: typeof payment?.method === 'string' ? payment.method : undefined, event: 'Razorpay payment captured' });
    if (eventType === 'payment.failed' && providerOrderId) await this.markPaymentStatus(providerOrderId, 'failed', { event: 'Razorpay payment failed' });
    if (refund && (eventType === 'refund.processed' || eventType === 'refund.failed')) await this.recordRefundWebhook(String(refund.payment_id ?? ''), String(refund.id ?? ''), eventType === 'refund.processed' ? 'processed' : 'failed');
    return true;
  },

  async recordRefundWebhook(paymentId: string, refundId: string, status: 'processed' | 'failed'): Promise<void> {
    const order = await OrderModel.findOne({ razorpayPaymentId: paymentId });
    if (!order) return;
    const refund = order.refunds.find((candidate) => candidate.providerRefundId === refundId);
    if (!refund) return;
    const statusChanged = refund.status !== status;
    refund.status = status;
    const refunded = order.refunds.filter((candidate) => candidate.status === 'processed').reduce((sum, candidate) => sum + candidate.amount, 0);
    order.refundAmount = refunded;
    if (status === 'processed') order.paymentStatus = refunded >= order.amountPaid ? 'refunded' : 'partially_refunded';
    reconcileCancellationRefundState(order as unknown as CancellationRefundOrder);
    if (statusChanged) order.timeline.push({ status: status === 'processed' ? order.paymentStatus : 'refund_failed', timestamp: new Date(), note: `Razorpay refund ${status}` });
    await order.save();
    await reconcileReturnRefundSafely(String(order._id));
  },

  async refund(orderId: string, amount: number, reason: string | undefined, adminId: string, idempotencyKey: string): Promise<unknown> {
    if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, 'Refund amount must be positive');
    const order = await OrderModel.findById(orderId);
    if (!order) throw new ApiError(404, 'Order not found');
    const existingRequest = order.refunds.find((candidate) => candidate.idempotencyKey === idempotencyKey);
    if (existingRequest) {
      if (existingRequest.amount !== amount || (existingRequest.reason ?? '') !== (reason ?? '')) throw new ApiError(409, 'Refund idempotency key was already used with different details');
      return { id: existingRequest.providerRefundId, amount: existingRequest.amount, status: existingRequest.status, reused: true };
    }
    if (order.paymentProvider !== 'razorpay' || !order.razorpayPaymentId) throw new ApiError(400, 'Only captured online payments can be refunded through Razorpay');
    const alreadyRefunded = order.refunds.filter((refund) => ['created', 'pending', 'processed'].includes(refund.status)).reduce((sum, refund) => sum + refund.amount, 0);
    if (amount > order.amountPaid - alreadyRefunded) throw new ApiError(400, 'Refund exceeds amount paid');
    const refund = await PaymentService.refund('razorpay', order.razorpayPaymentId, amount, idempotencyKey, { orderId, reason: reason ?? '' });
    if (order.refunds.some((existing) => existing.providerRefundId === refund.id)) return refund;
    order.refunds.push({ providerRefundId: refund.id, idempotencyKey, amount, status: refund.status, reason, requestedBy: new Types.ObjectId(adminId) });
    if (refund.status === 'processed') {
      order.refundAmount = money(order.refunds.filter((candidate) => candidate.status === 'processed').reduce((sum, candidate) => sum + candidate.amount, 0));
      order.paymentStatus = order.refundAmount >= order.amountPaid ? 'refunded' : 'partially_refunded';
      order.timeline.push({ status: order.paymentStatus, timestamp: new Date(), note: reason ? `Razorpay refund processed: ${reason}` : 'Razorpay refund processed' });
    } else {
      order.timeline.push({ status: 'refund_pending', timestamp: new Date(), note: reason ? `Refund requested: ${reason}` : 'Refund requested' });
    }
    reconcileCancellationRefundState(order as unknown as CancellationRefundOrder);
    await order.save();
    if (!idempotencyKey.startsWith('return-refund:')) await reconcileReturnRefundSafely(String(order._id));
    return refund;
  },

  async syncLatestRefund(orderId: string): Promise<unknown> {
    const order = await OrderModel.findById(orderId);
    if (!order) throw new ApiError(404, 'Order not found');
    if (order.paymentProvider !== 'razorpay' || !order.razorpayPaymentId) throw new ApiError(400, 'Only Razorpay refunds can be synchronized');
    const latest = [...order.refunds].reverse().find((refund) => Boolean(refund.providerRefundId));
    if (!latest?.providerRefundId) throw new ApiError(400, 'No provider refund is available to synchronize');
    const providerRefund = await PaymentService.fetchRazorpayRefund(latest.providerRefundId);
    const statusChanged = latest.status !== providerRefund.status;
    latest.status = providerRefund.status;
    const processed = money(order.refunds.filter((refund) => refund.status === 'processed').reduce((sum, refund) => sum + refund.amount, 0));
    order.refundAmount = processed;
    if (processed >= order.amountPaid && order.amountPaid > 0) order.paymentStatus = 'refunded';
    else if (processed > 0) order.paymentStatus = 'partially_refunded';
    reconcileCancellationRefundState(order as unknown as CancellationRefundOrder);
    if (statusChanged) order.timeline.push({ status: providerRefund.status === 'processed' ? order.paymentStatus : `refund_${providerRefund.status}`, timestamp: new Date(), note: `Razorpay refund synchronized: ${providerRefund.status}` });
    await order.save();
    await reconcileReturnRefundSafely(String(order._id));
    return order;
  },

  async markCollectionPaid(id: string, adminId: string, partial: boolean): Promise<unknown> {
    const order = await OrderModel.findById(id);
    if (!order) throw new ApiError(404, 'Order not found');
    if (partial ? order.paymentMode !== 'partial' : order.paymentMode !== 'cod') throw new ApiError(400, 'Payment mode does not match this action');
    if (order.orderStatus === 'cancelled') throw new ApiError(409, 'Payment collection cannot be recorded for a cancelled order');
    if (['paid', 'cod_collected'].includes(order.paymentStatus) && order.amountDue === 0) return order;
    order.amountPaid = order.total;
    order.amountDue = 0;
    order.paymentStatus = partial ? 'paid' : 'cod_collected';
    order.paymentProvider = partial ? 'manual' : 'cod';
    order.timeline.push({ status: partial ? 'paid' : 'cod_collected', timestamp: new Date(), note: partial ? `Remaining amount collected by admin ${adminId}` : `COD collected by admin ${adminId}` });
    await order.save();
    return order;
  },

  async cancelByCustomer(id: string, userId: string, input: CustomerCancellationInput): Promise<unknown> {
    if (!userId) throw new ApiError(401, 'Sign in is required to cancel an order');
    const reason = customerCancellationReasons[input.reasonCode];
    const details = input.details?.trim();
    if (!reason) throw new ApiError(400, 'Select a valid cancellation reason');
    if (input.reasonCode === 'other' && (!details || details.length < 10)) throw new ApiError(400, 'Please explain why you are cancelling this order');
    const order = await OrderModel.findById(id);
    if (!order) throw new ApiError(404, 'Order not found');
    if (!order.user || String(order.user) !== userId) throw new ApiError(403, 'Order access denied');
    if (order.paymentProvider === 'fastrr' && order.orderStatus === 'pending') throw new ApiError(409, 'This order is still being confirmed');
    // Fastrr and Shiprocket keep their own copy of this order; cancelling only in Cruisin would still ship it.
    if (order.paymentProvider === 'fastrr' && env.FASTRR_SHIPMENT_OWNER === 'fastrr' && order.orderStatus !== 'cancelled') {
      throw new ApiError(409, 'Contact Cruisin support to cancel this order');
    }
    if (order.orderStatus === 'cancelled') return order;
    if (!customerCancellableStatuses.has(order.orderStatus)) throw new ApiError(409, 'This order can no longer be cancelled online');
    const cancelledAt = new Date();
    const cancellation = { requestedBy: 'customer', reasonCode: input.reasonCode, reason, details, requestedAt: cancelledAt, cancelledAt, refundStatus: order.amountPaid > 0 ? 'required' : 'not_required', refundAmount: order.refundAmount ?? 0 };
    reconcileCancellationRefundState({ amountPaid: order.amountPaid, refunds: order.refunds, cancellation } as CancellationRefundOrder);
    const cancelled = await cancelOrderWithCompensation({
      orderId: id,
      filter: { user: userId, orderStatus: order.orderStatus, paymentStatus: order.paymentStatus, amountPaid: order.amountPaid },
      paymentStatus: order.amountPaid > 0 ? order.paymentStatus : 'cancelled',
      cancellation,
      timelineNote: `Customer cancelled: ${reason}${details ? ` — ${details}` : ''}`
    });
    if (!cancelled) {
      const current = await OrderModel.findById(id);
      if (current?.orderStatus === 'cancelled') return current;
      if (current?.paymentSettlementStartedAt) throw new ApiError(409, 'Payment is being finalized; wait a moment before cancelling');
      throw new ApiError(409, 'Order status changed; refresh and try again');
    }
    return cancelled;
  },

  async cancel(id: string, note?: string): Promise<unknown> {
    const order = await OrderModel.findById(id);
    if (!order) throw new ApiError(404, 'Order not found');
    // A held checkout never verifies on its own, so staff must be able to drop it and release its stock.
    const held = order.paymentProvider === 'fastrr' && order.orderStatus === 'pending' && Boolean(order.fastrrReview);
    if (order.paymentProvider === 'fastrr' && order.orderStatus === 'pending' && !held) throw new ApiError(409, 'Check the Fastrr payment before cancelling this order');
    if (order.orderStatus === 'cancelled') return order;
    const fastrrShipped = order.paymentProvider === 'fastrr' && env.FASTRR_SHIPMENT_OWNER === 'fastrr';
    if (fastrrShipped && await ShipmentModel.exists({ order: order._id, shipmentType: 'forward', awb: { $exists: true, $ne: null }, shipmentStatus: { $ne: 'cancelled' } })) {
      throw new ApiError(409, 'Cancel the shipment first. That cancels it in Shiprocket and then cancels this order.');
    }
    const cancelledAt = new Date();
    const details = [
      note?.trim(),
      held ? 'If Fastrr collected money, refund it in Fastrr.' : '',
      fastrrShipped ? 'Also cancel this order in the Shiprocket panel: Fastrr created it there.' : ''
    ].filter(Boolean).join(' — ') || undefined;
    const cancellation = { requestedBy: 'admin', reasonCode: 'admin_cancelled', reason: 'Cancelled by Cruisin', details, requestedAt: cancelledAt, cancelledAt, refundStatus: order.amountPaid > 0 ? 'required' : 'not_required', refundAmount: order.refundAmount ?? 0 };
    reconcileCancellationRefundState({ amountPaid: order.amountPaid, refunds: order.refunds, cancellation } as CancellationRefundOrder);
    const cancelled = await cancelOrderWithCompensation({
      orderId: id,
      filter: { orderStatus: order.orderStatus, paymentStatus: order.paymentStatus, amountPaid: order.amountPaid },
      paymentStatus: order.amountPaid > 0 ? order.paymentStatus : 'cancelled',
      cancellation,
      timelineNote: details || 'Order cancelled by Cruisin'
    });
    if (!cancelled) {
      const current = await OrderModel.findById(id);
      if (current?.orderStatus === 'cancelled') return current;
      if (current?.paymentSettlementStartedAt) throw new ApiError(409, 'Payment is being finalized; wait a moment before cancelling');
      throw new ApiError(409, 'Order status changed; refresh and try again');
    }
    return cancelled;
  },

  async list(userId: string): Promise<unknown[]> {
    // A checkout the shopper opened but never completed is not an order to them.
    const orders = await OrderModel.find({ user: userId, ...exceptUnfinishedCheckouts }).sort({ createdAt: -1 }).lean();
    return orders.map(shopperOrderRead);
  },
  async adminList(view: 'active' | 'archived' | 'all' | 'unfinished' = 'active'): Promise<unknown[]> {
    // Unfinished checkouts have their own view so they are never mistaken for orders to fulfil.
    const archive = view === 'archived' ? { archivedAt: { $exists: true } } : view === 'active' ? { archivedAt: { $exists: false } } : {};
    const filter = view === 'unfinished' ? unfinishedCheckout : { ...archive, ...exceptUnfinishedCheckouts };
    const orders = await OrderModel.find(filter).sort({ createdAt: -1 }).lean();
    return (await withAdminOrderImages(orders)).map(normalizeOrderRead);
  },
  async adminById(id: string): Promise<unknown> {
    const order = await OrderModel.findById(id).lean();
    if (!order) throw new ApiError(404, 'Order not found');
    const [withImage] = await withAdminOrderImages([order]);
    return normalizeOrderRead(withImage);
  },
  async byId(id: string, user: { userId: string; role: string } | undefined): Promise<unknown> {
    const order = await OrderModel.findById(id).lean();
    if (!order) throw new ApiError(404, 'Order not found');
    if (!user || !order.user || String(order.user) !== user.userId) throw new ApiError(403, 'Order access denied');
    return shopperOrderRead(order);
  },
  async updateStatus(id: string, input: { status: string; note?: string; trackingNumber?: string }): Promise<unknown> {
    const order = await OrderModel.findById(id);
    if (!order) throw new ApiError(404, 'Order not found');
    if (order.orderStatus === input.status) return order;
    if (!(orderStatusTransitions[order.orderStatus] ?? []).includes(input.status)) {
      throw new ApiError(409, `Order cannot move from ${order.orderStatus} to ${input.status}`);
    }
    if (input.status === 'cancelled') return this.cancel(id, input.note);
    if (order.paymentProvider === 'fastrr' && order.orderStatus === 'pending') {
      throw new ApiError(409, 'Only Fastrr can confirm this order. Use Re-check with Fastrr, or cancel it.');
    }
    const updated = await OrderModel.findOneAndUpdate(
      { _id: id, orderStatus: order.orderStatus },
      { orderStatus: input.status, trackingNumber: input.trackingNumber, $push: { timeline: { status: input.status, timestamp: new Date(), note: input.note } } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new ApiError(409, 'Order status changed; refresh and try again');
    return updated;
  },
  async updateShippingAddress(id: string, shippingAddress: Record<string, string>, adminId: string): Promise<unknown> {
    const order = await OrderModel.findById(id);
    if (!order) throw new ApiError(404, 'Order not found');
    const providerShipment = await ShipmentModel.exists({
      order: order._id,
      shipmentType: 'forward',
      $or: [{ providerOrderId: { $exists: true, $ne: '' } }, { providerShipmentId: { $exists: true, $ne: '' } }]
    });
    if (providerShipment) throw new ApiError(409, 'Shipping address cannot be changed after a Shiprocket order has been created');
    const updated = await OrderModel.findOneAndUpdate(
      { _id: order._id },
      {
        $set: { shippingAddress },
        $push: { timeline: { status: order.orderStatus, timestamp: new Date(), note: `Shipping address updated by admin ${adminId}` } }
      },
      { returnDocument: 'after' }
    );
    if (!updated) throw new ApiError(409, 'Order changed; refresh and try again');
    return updated;
  }
};
