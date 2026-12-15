// Governed by .rules v1.0
import { Schema, model, type InferSchemaType } from 'mongoose';

const addressSchema = new Schema(
  {
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    line1: { type: String, required: true, trim: true },
    line2: { type: String, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    postalCode: { type: String, required: true, trim: true },
    country: { type: String, required: true, trim: true }
  },
  { _id: false }
);

const itemSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variant: { type: Schema.Types.ObjectId, required: true },
    title: { type: String, required: true, trim: true },
    sku: { type: String, required: true, trim: true },
    productCode: { type: String, trim: true, default: '' },
    hsn: { type: String, trim: true, default: '' },
    hsnCode: { type: String, trim: true, default: '' },
    gstPercent: { type: Number, min: 0, default: 5 },
    mrp: { type: Number, min: 0 },
    size: { type: String, trim: true },
    color: { type: String, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true, min: 0 },
    unitCostBreakdown: {
      manufacturing: { type: Number, min: 0, default: 0 },
      packaging: { type: Number, min: 0, default: 0 },
      marketing: { type: Number, min: 0, default: 0 },
      handling: { type: Number, min: 0, default: 0 },
      other: { type: Number, min: 0, default: 0 }
    },
    unitCostTotal: { type: Number, min: 0, default: 0 },
    image: { type: String, required: true }
  },
  { _id: false }
);

const timelineSchema = new Schema(
  {
    status: { type: String, required: true },
    timestamp: { type: Date, required: true, default: Date.now },
    note: { type: String, trim: true }
  },
  { _id: false }
);

const paymentAttemptSchema = new Schema({ providerOrderId: { type: String, index: true }, providerPaymentId: { type: String, index: true }, amount: { type: Number, required: true, min: 0 }, status: { type: String, required: true }, method: { type: String, trim: true }, errorCode: { type: String, trim: true }, errorDescription: { type: String, trim: true }, createdAt: { type: Date, default: Date.now } }, { _id: true });
const refundSchema = new Schema({ providerRefundId: { type: String, index: true }, idempotencyKey: { type: String, trim: true }, amount: { type: Number, required: true, min: 0 }, status: { type: String, required: true }, reason: { type: String, trim: true }, requestedBy: { type: Schema.Types.ObjectId, ref: 'User' }, createdAt: { type: Date, default: Date.now } }, { _id: true });
const cancellationSchema = new Schema({
  requestedBy: { type: String, enum: ['customer', 'admin'], required: true },
  reasonCode: { type: String, enum: ['changed_mind', 'wrong_item', 'delivery_too_slow', 'found_better_option', 'other', 'payment_cancelled', 'admin_cancelled'], required: true },
  reason: { type: String, required: true, trim: true },
  details: { type: String, trim: true },
  requestedAt: { type: Date, required: true, default: Date.now },
  cancelledAt: { type: Date, required: true, default: Date.now },
  refundStatus: { type: String, enum: ['not_required', 'required', 'pending', 'partially_refunded', 'refunded', 'failed'], required: true, default: 'not_required' },
  refundAmount: { type: Number, min: 0, default: 0 }
}, { _id: false });

const metaAttributionSchema = new Schema({
  pixelId: { type: String, required: true },
  consentRef: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  clientUserAgent: { type: String, required: true },
  clientIp: String,
  fbp: String,
  fbc: String,
  // SHA-256 of the email Fastrr collected; removed with the rest once the Purchase is queued.
  emailHash: String
}, { _id: false });

const metaPurchaseSchema = new Schema({
  eventId: { type: String, required: true },
  pixelId: { type: String, required: true },
  confirmedAt: { type: Date, required: true }
}, { _id: false });

const orderSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    sessionId: { type: String, index: true },
    items: { type: [itemSchema], required: true },
    shippingAddress: { type: addressSchema, required(this: { fastrrHostedDelivery?: boolean; orderStatus?: string }) { return !this.fastrrHostedDelivery || !['pending', 'cancelled'].includes(this.orderStatus ?? ''); } },
    billingAddress: { type: addressSchema, required(this: { fastrrHostedDelivery?: boolean; orderStatus?: string }) { return !this.fastrrHostedDelivery || !['pending', 'cancelled'].includes(this.orderStatus ?? ''); } },
    orderNumber: { type: String, unique: true, sparse: true, index: true },
    packingVerifiedAt: { type: Date },
    checkoutIdempotencyKey: { type: String, trim: true },
    checkoutRequestHash: { type: String, trim: true },
    checkoutCartVersion: { type: Number, min: 0 },
    metaAttribution: { type: metaAttributionSchema, select: false },
    metaPurchase: { type: metaPurchaseSchema },
    metaPurchasePending: { type: Boolean, select: false },
    metaCheckoutEventId: { type: String, trim: true, sparse: true, index: true },
    paymentMethod: { type: String, enum: ['razorpay', 'stripe', 'cod', 'fastrr'], required: true },
    paymentMode: { type: String, enum: ['online', 'cod', 'partial'], default: 'online', index: true },
    shippingMethod: { type: String, enum: ['standard', 'express'], default: 'standard' },
    paymentProvider: { type: String, enum: ['razorpay', 'stripe', 'cod', 'manual', 'fastrr'], default: 'razorpay' },
    fastrrOrderId: { type: String, unique: true, sparse: true, select: false },
    fastrrHostedDelivery: { type: Boolean },
    fastrrToken: { type: String, select: false },
    fastrrVariantIds: { type: [Number], default: undefined, select: false },
    fastrrSessionExpiresAt: { type: Date, select: false },
    fastrrNextSyncAt: { type: Date, select: false },
    fastrrCartId: { type: Schema.Types.ObjectId, select: false },
    fastrrReview: { type: Boolean, default: undefined },
    // Signed-out Fastrr checkout: the guest bag it came from and the hash of the browser's one-time sign-in claim.
    fastrrGuestSessionId: { type: String, select: false },
    fastrrGuestClaimHash: { type: String, select: false },
    fastrrGuestClaimedAt: { type: Date, select: false },
    checkoutVisitorHash: { type: String, select: false },
    requestFence: { type: Number, select: false },
    paymentStatus: { type: String, enum: ['pending', 'authorized', 'paid', 'failed', 'partially_paid', 'cod_pending', 'cod_collected', 'refunded', 'partially_refunded', 'cancelled'], default: 'pending', index: true },
    orderStatus: { type: String, enum: ['pending', 'placed', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned'], default: 'pending', index: true },
    fulfillmentStatus: { type: String, enum: ['unfulfilled', 'pending_logistics', 'ready_to_ship', 'partially_fulfilled', 'fulfilled', 'logistics_error', 'cancelled', 'returned'], default: 'unfulfilled', index: true },
    logisticsQuoteId: { type: String, trim: true, index: true },
    subtotal: { type: Number, required: true, min: 0 },
    tax: { type: Number, required: true, min: 0 },
    shipping: { type: Number, required: true, min: 0 },
    discount: { type: Number, required: true, min: 0, default: 0 },
    couponDiscount: { type: Number, min: 0, default: 0 },
    bundleDiscount: { type: Number, min: 0, default: 0 },
    bundleDiscountLabel: { type: String, trim: true, default: '' },
    codFee: { type: Number, required: true, min: 0, default: 0 },
    total: { type: Number, required: true, min: 0 },
    amountPaid: { type: Number, required: true, min: 0, default: 0 },
    amountDue: { type: Number, required: true, min: 0, default: 0 },
    stockReserved: { type: Boolean, default: false },
    stockReservationExpiresAt: { type: Date, index: true },
    stockReservationReleasedAt: { type: Date },
    paymentSettlementStartedAt: { type: Date },
    couponCode: { type: String, uppercase: true, trim: true, index: true },
    refundAmount: { type: Number, min: 0, default: 0 },
    razorpayOrderId: { type: String, index: true },
    razorpayPaymentId: { type: String, index: true },
    stripePaymentIntentId: { type: String, index: true },
    trackingNumber: { type: String, trim: true, index: true },
    notes: { type: String, trim: true },
    adminNotes: { type: String, trim: true },
    paymentAttempts: { type: [paymentAttemptSchema], default: [] },
    refunds: { type: [refundSchema], default: [] },
    cancellation: { type: cancellationSchema },
    timeline: { type: [timelineSchema], default: [] },
    analyticsTestBatchId: { type: String, trim: true, index: true },
    isAnalyticsTestData: { type: Boolean, default: false, index: true },
    isTestOrder: { type: Boolean, default: false },
    archivedAt: { type: Date },
    archivedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    archiveReason: { type: String, trim: true, maxlength: 500 },
    confirmationEmailSentAt: { type: Date },
    fulfillmentPreparedAt: { type: Date },
    customerSnapshotSynchronizedAt: { type: Date }
  },
  { timestamps: true }
);

const removePrivateMeta = (_document: unknown, result: Record<string, unknown>): Record<string, unknown> => {
  delete result.metaAttribution;
  delete result.metaPurchasePending;
  delete result.fastrrToken;
  delete result.fastrrVariantIds;
  delete result.fastrrCartId;
  delete result.fastrrGuestSessionId;
  delete result.fastrrGuestClaimHash;
  delete result.fastrrGuestClaimedAt;
  delete result.checkoutVisitorHash;
  delete result.requestFence;
  return result;
};
orderSchema.set('toJSON', { transform: removePrivateMeta });
orderSchema.set('toObject', { transform: removePrivateMeta });

orderSchema.index({ createdAt: -1, orderStatus: 1 });
orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ createdAt: -1, paymentStatus: 1, orderStatus: 1 });
orderSchema.index({ fulfillmentStatus: 1, createdAt: -1 });
orderSchema.index(
  { user: 1, checkoutIdempotencyKey: 1 },
  { unique: true, partialFilterExpression: { checkoutIdempotencyKey: { $type: 'string' } } }
);
orderSchema.index({ stockReserved: 1, stockReservationExpiresAt: 1, paymentStatus: 1 });
orderSchema.index({ fastrrNextSyncAt: 1 }, { sparse: true });
orderSchema.index({ fastrrGuestSessionId: 1, createdAt: -1 }, { partialFilterExpression: { fastrrGuestSessionId: { $type: 'string' } } });

orderSchema.index(
  { 'metaPurchase.pixelId': 1, 'metaPurchase.confirmedAt': 1 },
  { partialFilterExpression: { metaPurchasePending: true } }
);
orderSchema.index(
  { 'metaAttribution.expiresAt': 1 },
  { partialFilterExpression: { 'metaAttribution.expiresAt': { $exists: true } } }
);

orderSchema.index({stockReserved:1,orderStatus:1,"items.variant":1});

export type OrderDocument = InferSchemaType<typeof orderSchema>;
export const OrderModel = model('Order', orderSchema);
