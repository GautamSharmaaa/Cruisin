import { createHmac } from 'node:crypto';
import axios from 'axios';
import { z } from 'zod';
import { ApiError } from '../utils/api-error.js';

interface FastrrCredentials { apiKey: string; apiSecret: string }

const rupees = z.number().nonnegative();
const catalogId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const checkoutInput = z.object({
  items: z.array(z.object({
    variantId: catalogId,
    quantity: z.number().int().positive()
  })).nonempty().refine(items => new Set(items.map(item => item.variantId)).size === items.length, 'Each variant must appear once'),
  redirectUrl: z.url({ protocol: /^https$/ }),
  merchantReference: z.string().min(1).max(120),
  discount: z.object({ couponCode: z.string().min(1), amount: rupees }).optional()
});

export const fastrrOrderIdSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,128}$/);
const providerError = z.object({ error: z.object({ message: z.string() }) });
const isInvalidOtp = (data: unknown): boolean => {
  const parsed = providerError.safeParse(data);
  return parsed.success && /^invalid otp\b/i.test(parsed.data.error.message);
};

const checkoutResult = z.object({
  token: z.string().min(1),
  expires_at: z.iso.datetime({ offset: true }),
  data: z.object({ order_id: fastrrOrderIdSchema })
});

const providerAddress = z.object({
  first_name: z.string(), last_name: z.string().nullish(), phone: z.string(),
  line1: z.string(), line2: z.string().nullish(), city: z.string(), state: z.string(),
  pincode: z.union([z.string(), z.number().int()]), country: z.string()
});
const orderResult = z.object({
  order_id: fastrrOrderIdSchema,
  status: z.enum(['CREATED', 'INITIATED', 'FAILED', 'SUCCESS']),
  payment_type: z.enum(['CASH_ON_DELIVERY', 'PREPAID']).nullish(),
  payment_status: z.enum(['Pending', 'Success', 'Failed']).nullish(),
  total_amount_payable: rupees.nullish(),
  shipping_charges: rupees.nullish(),
  cod_charges: rupees.nullish(),
  subtotal_price: rupees.nullish(),
  total_discount: rupees.nullish(),
  shipping_plan: z.string().nullish(),
  // Recorded for staff only, so an unexpected shape must not fail verification.
  email: z.string().nullish().catch(undefined),
  coupon_codes: z.array(z.string()).nullish().catch(undefined),
  // The phone the shopper verified with Fastrr's sign-in code.
  phone: z.union([z.string(), z.number()]).transform(String).nullish(),
  cart_data: z.object({items: z.array(z.object({
    variant_id: z.union([catalogId, z.string().regex(/^[1-9][0-9]{0,15}$/)]).transform(String),
    quantity: z.number().int().positive()
  }))}).nullish(),
  shipping_address: providerAddress.nullish(),
  billing_address: providerAddress.nullish(),
  payments: z.array(z.object({
    txn_id: z.string().nullish(),
    payment_status: z.string(),
    amount_received: rupees.nullish(),
    payment_method: z.string().nullish()
  })).nullish()
});

export type FastrrOrderDetails = z.output<typeof orderResult>;
// Keep credentials and signing on the server. The checkout flow owns stock
// reservations and reconciliation before it finalizes any order.
export function createFastrrCheckoutClient({ apiKey, apiSecret }: FastrrCredentials) {
  if (!apiKey.trim() || !apiSecret.trim()) throw new Error('Fastrr production API credentials are required');
  const http = axios.create({
    baseURL: 'https://checkout-api.shiprocket.com',
    timeout: 10_000,
    maxRedirects: 0
  });

  async function post<T extends z.ZodType>(
    path: string, body: object, schema: T, auth: 'signed' | 'otp' | 'customer' = 'signed'
  ): Promise<z.output<T>> {
    const payload = JSON.stringify(auth === 'signed' ? { ...body, timestamp: new Date().toISOString() } : body);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth === 'signed') {
      headers['X-Api-Key'] = apiKey;
      headers['X-Api-HMAC-SHA256'] = createHmac('sha256', apiSecret).update(payload, 'utf8').digest('base64');
    }
    let data: unknown;
    try {
      const result = await http.post<unknown>(path, payload, { headers });
      data = result.data;
    } catch (error) {
      if (auth === 'otp' && axios.isAxiosError(error) && isInvalidOtp(error.response?.data)) {
        throw new ApiError(400, 'The Shiprocket code is incorrect');
      }
      const timedOut = axios.isAxiosError(error) && error.code === 'ECONNABORTED';
      throw new ApiError(timedOut ? 504 : 502, timedOut ? 'Fastrr API timed out' : 'Fastrr API request failed');
    }
    if (auth === 'otp' && isInvalidOtp(data)) throw new ApiError(400, 'The Shiprocket code is incorrect');
    const envelope = z.object({ ok: z.literal(true), result: z.unknown() }).safeParse(data);
    const response = schema.safeParse(envelope.success ? envelope.data.result : undefined);
    if (!response.success) throw new ApiError(502, 'Fastrr API did not return a valid result');
    return response.data;
  }

  return {
    async requestLoginOtp(phone: string) {
      return post('/api/v1/access-token/s2s-login/initiate', {
        country_code: '91', phone, modes: ['SMS']
      }, z.object({ token: z.string().min(1) }));
    },
    async verifyLoginOtp(token: string, otp: string) {
      const verified = await post('/api/v1/access-token/s2s-login/verify', {
        token, otp, user_address_consent: false
      }, z.object({ authorised_customer_token: z.string().min(1) }), 'otp');
      return post('/api/v1/customer-data', { token: verified.authorised_customer_token },
        z.object({ phone: z.string(), country_code: z.union([z.string(), z.number()]).nullish() }), 'customer');
    },
    async createSession(input: z.input<typeof checkoutInput>) {
      const intent = checkoutInput.parse(input);
      return post('/api/v1/access-token/checkout', {
        cart_data: {
          items: intent.items.map(item => ({ variant_id: String(item.variantId), quantity: item.quantity })),
          custom_attributes: { cruisin_reference: intent.merchantReference },
          mobile_app: false,
          ...(intent.discount ? { cart_discount: { coupon_code: intent.discount.couponCode, amount: intent.discount.amount } } : {})
        },
        redirect_url: intent.redirectUrl
      }, checkoutResult);
    },
    async fetchOrder(orderId: string) {
      const requestedId = fastrrOrderIdSchema.parse(orderId);
      const order = await post('/api/v1/custom-platform-order/details', { order_id: requestedId }, orderResult);
      if (order.order_id !== requestedId) throw new ApiError(502, 'Fastrr checkout order ID does not match the request');
      return order;
    }
  };
}
