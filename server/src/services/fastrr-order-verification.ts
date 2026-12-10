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
  shippingAddress: { postalCode: string };
}

export function verifyFastrrOrder(order: CheckoutSnapshot, details: FastrrOrderDetails) {
  if (details.status !== 'SUCCESS') return { state: 'pending' as const };
  const cod = order.paymentMode === 'cod';
  const shipping = address(details.shipping_address);
  const billing = details.billing_address ? address(details.billing_address) : shipping;
  const variants = order.fastrrVariantIds ?? [];
  const expectedCart = order.items.map((item, i) => ({ variant_id: String(variants[i]), quantity: item.quantity }));
  if (!details.cart_data || variants.length !== order.items.length ||
      cartKey(details.cart_data.items) !== cartKey(expectedCart)) {
    return { state: 'review' as const, reason: 'Fastrr items do not match the reserved bag' };
  }
  if (!shipping?.success || !billing?.success || shipping.data.postalCode !== order.shippingAddress.postalCode) {
    return { state: 'review' as const, reason: 'Fastrr address does not match the quoted delivery area' };
  }
  if (details.shipping_plan?.trim().toLowerCase() !== order.shippingMethod ||
      paise(details.shipping_charges) !== paise(order.shipping) ||
      paise(details.cod_charges ?? 0) !== paise(order.codFee) ||
      paise(details.subtotal_price) !== paise(order.subtotal) ||
      paise(details.total_discount ?? 0) !== paise(order.discount) ||
      paise(details.total_amount_payable) !== paise(order.total)) {
    return { state: 'review' as const, reason: 'Fastrr delivery or totals differ from the reserved order' };
  }
  const captured = (details.payments ?? []).filter(payment => payment.payment_status === 'Success' && (payment.amount_received ?? 0) > 0);
  if (cod) {
    if (details.payment_type !== 'CASH_ON_DELIVERY' || captured.length || details.payment_status === 'Failed') {
      return { state: 'review' as const, reason: 'Fastrr did not confirm a full COD order' };
    }
    return { state: 'cod' as const, shipping: shipping.data, billing: billing.data };
  }
  if (details.payment_type !== 'PREPAID') return { state: 'review' as const, reason: 'Fastrr payment mode changed' };
  if (details.payment_status === 'Pending') return { state: 'pending' as const };
  const payment = captured[0];
  if (details.payment_status !== 'Success' || captured.length !== 1 || !payment?.txn_id ||
      paise(payment.amount_received) !== paise(order.total)) {
    return { state: 'review' as const, reason: 'Fastrr payment does not match the order total' };
  }
  return { state: 'paid' as const, shipping: shipping.data, billing: billing.data, transactionId: payment.txn_id, method: payment.payment_method };
}
