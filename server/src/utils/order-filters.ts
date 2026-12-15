import type { BuiltFilter } from './query-filter.js';

/**
 * A Fastrr checkout nobody has finished. Stock is held from the moment its window opens, but the
 * customer and address only arrive with a completed order. Anything needing staff is never one.
 */
export const unfinishedCheckout: BuiltFilter = {
  paymentProvider: 'fastrr', shippingAddress: { $exists: false }, fastrrReview: { $ne: true }
};

export const exceptUnfinishedCheckouts: BuiltFilter = { $nor: [unfinishedCheckout] };
