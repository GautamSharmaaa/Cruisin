import { z } from 'zod';
import type { FastrrOrderDetails } from './fastrr-checkout-client.js';
import { normalizeIndiaCountry } from '../utils/india-address.js';

type ProviderAddress = NonNullable<FastrrOrderDetails['shipping_address']>;
const addressSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().regex(/^(?:\+91|91)?[6-9]\d{9}$/),
  line1: z.string().trim().min(2).max(250),
  line2: z.string().trim().max(250).optional(),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  postalCode: z.string().regex(/^[1-9]\d{5}$/),
  country: z.literal('India')
});

const address = (input: ProviderAddress | undefined | null) => input && addressSchema.safeParse({
  fullName: [input.first_name, input.last_name].filter(Boolean).join(' '),
  phone: input.phone.replace(/[\s-]/g, ''),
  line1: input.line1,
  line2: input.line2 ?? undefined,
  city: input.city,
  state: input.state,
  postalCode: String(input.pincode),
  country: normalizeIndiaCountry(input.country)
});

/** The delivery and billing details the shopper gave Fastrr, when they are complete enough to store. */
export const fastrrCheckoutAddresses = (details: FastrrOrderDetails) => {
  const shipping = address(details.shipping_address);
  const billing = details.billing_address ? address(details.billing_address) : shipping;
  return shipping?.success && billing?.success ? { shipping: shipping.data, billing: billing.data } : undefined;
};

/** How the shopper chose to pay and where Fastrr says to write, for the order's timeline. */
export const fastrrCheckoutSummary = (details: FastrrOrderDetails): string => [
  details.payment_type === 'CASH_ON_DELIVERY' ? 'cash on delivery' : details.payment_type === 'PREPAID' ? 'prepaid' : undefined,
  details.email ? 'email ' + details.email : undefined
].filter(Boolean).join(', ');

const paise = (value: number | undefined | null): number | undefined => value == null ? undefined : Math.round(value * 100);
const cartKey = (items: Array<{ variant_id: string; quantity: number }>): string =>
  JSON.stringify(items.map(({ variant_id, quantity }) => [variant_id, quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

interface CheckoutSnapshot {
  paymentMode?: string | null;
  items: Array<{quantity: number}>;
  fastrrVariantIds?: number[] | null;
  subtotal: number;
  discount: number;
  shipping: number;
  codFee: number;
  total: number;
  shippingMethod?: string | null;
  shippingAddress?: { postalCode: string } | null;
  fastrrHostedDelivery?: boolean | null;
  couponCode?: string | null;
}

export function verifyFastrrOrder(order: CheckoutSnapshot, details: FastrrOrderDetails) {
  if (details.status !== 'SUCCESS') return { state: 'pending' as const };
  const hosted = Boolean(order.fastrrHostedDelivery);
  const cod = hosted ? details.payment_type === 'CASH_ON_DELIVERY' : order.paymentMode === 'cod';
  const shipping = address(details.shipping_address);
  const billing = details.billing_address ? address(details.billing_address) : shipping;
  const variants = order.fastrrVariantIds ?? [];
  const expectedCart = order.items.map((item, i) => ({ variant_id: String(variants[i]), quantity: item.quantity }));
  if (!details.cart_data || variants.length !== order.items.length ||
      cartKey(details.cart_data.items) !== cartKey(expectedCart)) {
    return { state: 'review' as const, reason: 'Fastrr items do not match the reserved bag' };
  }
  if (!shipping?.success || !billing?.success || (!hosted && shipping.data.postalCode !== order.shippingAddress?.postalCode)) {
    return { state: 'review' as const, reason: 'Fastrr did not confirm a valid delivery address for this order' };
  }
  const plan = details.shipping_plan?.trim().toLowerCase();
  // Fastrr names hosted delivery plans itself (e.g. "Standard Delivery"); the label is informational there.
  const method: 'standard' | 'express' | undefined = plan === 'standard' || plan === 'express' ? plan
    : hosted ? (plan?.includes('express') ? 'express' : 'standard') : undefined;
  const shippingCharge = paise(details.shipping_charges);
  const codCharge = paise(details.cod_charges ?? 0)!;
  const total = paise(details.total_amount_payable);
  // Coupons are applied inside Fastrr's checkout, so a hosted order takes the discount Fastrr reports (read
  // server to server) as long as its own figures add up. A quoted order must match Cruisin's discount.
  const discount = hosted ? paise(details.total_discount ?? 0)! : paise(order.discount)!;
  // TESTSRC (99% off) also exists in Shiprocket's dashboard: it may only confirm a discount Cruisin itself quoted.
  const unquotedTestCoupon = discount !== paise(order.discount) &&
    Boolean(details.coupon_codes?.some(code => code.trim().toUpperCase() === 'TESTSRC'));
  if (!method || shippingCharge === undefined || total === undefined ||
      (!hosted && (method !== order.shippingMethod || shippingCharge !== paise(order.shipping) || codCharge !== paise(order.codFee))) ||
      (hosted && !cod && codCharge > 0) ||
      paise(details.subtotal_price) !== paise(order.subtotal) ||
      (!hosted && paise(details.total_discount ?? 0) !== discount) ||
      (hosted && total <= 0) ||
      unquotedTestCoupon ||
      total !== (hosted ? paise(order.subtotal)! - discount + shippingCharge + codCharge : paise(order.total))) {
    const coupons = details.coupon_codes?.length ? ' ' + details.coupon_codes.join(' ') : '';
    const amounts = `Fastrr total ₹${details.total_amount_payable ?? '?'}, discount ₹${details.total_discount ?? 0}${coupons}; reserved total ₹${order.total}`;
    return { state: 'review' as const, reason: `Fastrr delivery or totals differ from the reserved order (${amounts})` };
  }
  const delivery = { method, shipping: shippingCharge / 100, codFee: codCharge / 100, total: total / 100, discount: discount / 100 };
  const captured = (details.payments ?? []).filter(payment => payment.payment_status === 'Success' && (payment.amount_received ?? 0) > 0);
  if (cod) {
    if (details.payment_type !== 'CASH_ON_DELIVERY' || captured.length || details.payment_status === 'Failed') {
      return { state: 'review' as const, reason: 'Fastrr did not confirm a full COD order' };
    }
    return { state: 'cod' as const, shipping: shipping.data, billing: billing.data, delivery };
  }
  if (details.payment_type !== 'PREPAID') return { state: 'review' as const, reason: 'Fastrr payment mode changed' };
  if (details.payment_status === 'Pending') return { state: 'pending' as const };
  const payment = captured[0];
  if (details.payment_status !== 'Success' || captured.length !== 1 || !payment?.txn_id ||
      paise(payment.amount_received) !== total) {
    return { state: 'review' as const, reason: 'Fastrr payment does not match the order total' };
  }
  return { state: 'paid' as const, shipping: shipping.data, billing: billing.data, transactionId: payment.txn_id, method: payment.payment_method, delivery };
}
