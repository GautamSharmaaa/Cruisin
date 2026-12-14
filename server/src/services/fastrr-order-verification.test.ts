import { describe, expect, it } from 'vitest';
import { verifyFastrrOrder } from './fastrr-order-verification.js';

const address = { first_name: 'Test', last_name: 'Buyer', phone: '9876543210', line1: 'Flat 1, Test Road', city: 'Ghaziabad', state: 'Uttar Pradesh', pincode: '201318', country: 'India' };
const hostedPilot = {
  items: [{ quantity: 1 }], fastrrVariantIds: [101], subtotal: 1999, discount: 1979.01, shipping: 0, codFee: 0, total: 19.99,
  paymentMode: 'online', fastrrHostedDelivery: true, couponCode: 'TESTSRC'
};
const details = (overrides: Record<string, unknown> = {}) => ({
  order_id: 'fastrr-order-1', status: 'SUCCESS' as const, payment_type: 'CASH_ON_DELIVERY' as const, payment_status: 'Pending' as const,
  shipping_plan: 'Standard Delivery', shipping_charges: 0, cod_charges: 0, subtotal_price: 1999, total_discount: 1979.01,
  total_amount_payable: 19.99, cart_data: { items: [{ variant_id: '101', quantity: 1 }] }, shipping_address: address, payments: [],
  ...overrides
});

describe('verifyFastrrOrder for Fastrr-hosted delivery', () => {
  it('accepts a pilot TESTSRC order paid by cash on delivery', () => {
    expect(verifyFastrrOrder(hostedPilot, details())).toMatchObject({
      state: 'cod', delivery: { method: 'standard', shipping: 0, codFee: 0, total: 19.99 }
    });
  });

  it('reads an express plan label', () => {
    expect(verifyFastrrOrder(hostedPilot, details({ shipping_plan: 'Express Delivery', shipping_charges: 99, total_amount_payable: 118.99 })))
      .toMatchObject({ state: 'cod', delivery: { method: 'express', shipping: 99, total: 118.99 } });
  });

  it('still reviews totals that differ from the reserved bag', () => {
    expect(verifyFastrrOrder(hostedPilot, details({ total_discount: 1999, total_amount_payable: 0 })))
      .toMatchObject({ state: 'review' });
  });

  it('takes a coupon applied inside Fastrr, but not the test coupon Cruisin never quoted', () => {
    const plain = { ...hostedPilot, discount: 0, couponCode: undefined };
    expect(verifyFastrrOrder(plain, details({ coupon_codes: ['FASTRR50'] })))
      .toMatchObject({ state: 'cod', delivery: { discount: 1979.01, total: 19.99 } });
    expect(verifyFastrrOrder(plain, details({ coupon_codes: ['testsrc'] }))).toMatchObject({ state: 'review' });
  });

  it('keeps the strict plan check when Cruisin quoted delivery', () => {
    expect(verifyFastrrOrder({ ...hostedPilot, fastrrHostedDelivery: false, paymentMode: 'cod', shippingMethod: 'standard', shippingAddress: { postalCode: '201318' } }, details()))
      .toMatchObject({ state: 'review' });
  });
});
