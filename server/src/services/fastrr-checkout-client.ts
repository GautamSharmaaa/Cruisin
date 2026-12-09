import { createHmac } from 'node:crypto';
import axios from 'axios';
import { z } from 'zod';
import { ApiError } from '../utils/api-error.js';

interface SandboxCredentials { apiKey: string; apiSecret: string }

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

const checkoutResult = z.object({
  token: z.string().min(1),
  expires_at: z.iso.datetime({ offset: true }),
  data: z.object({ order_id: z.string().min(1) })
});

const orderResult = z.object({
  order_id: z.string().min(1),
  status: z.enum(['CREATED', 'INITIATED', 'FAILED', 'SUCCESS']),
  payment_type: z.enum(['CASH_ON_DELIVERY', 'PREPAID']).nullish(),
  payment_status: z.enum(['Pending', 'Success', 'Failed']).nullish(),
  total_amount_payable: rupees.nullish(),
  shipping_charges: rupees.nullish()
});

// These calls are server-side only. Wiring session creation into checkout requires
// reservation and order reconciliation rules confirmed against the merchant sandbox.
export function createFastrrSandboxClient({ apiKey, apiSecret }: SandboxCredentials) {
  if (!apiKey.trim() || !apiSecret.trim()) throw new Error('Fastrr sandbox API credentials are required');
  const http = axios.create({
    baseURL: 'https://fastrr-api-dev.pickrr.com',
    timeout: 10_000,
    maxRedirects: 0
  });

  async function post<T extends z.ZodType>(path: string, body: object, schema: T): Promise<z.output<T>> {
    const payload = JSON.stringify({ ...body, timestamp: new Date().toISOString() });
    const signature = createHmac('sha256', apiSecret).update(payload, 'utf8').digest('base64');
    let data: unknown;
    try {
      const result = await http.post<unknown>(path, payload, {
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': apiKey,
          'X-Api-HMAC-SHA256': signature
        }
      });
      data = result.data;
    } catch (error) {
      const timedOut = axios.isAxiosError(error) && error.code === 'ECONNABORTED';
      throw new ApiError(timedOut ? 504 : 502, timedOut ? 'Fastrr sandbox timed out' : 'Fastrr sandbox request failed');
    }
    const envelope = z.object({ ok: z.literal(true), result: z.unknown() }).safeParse(data);
    const response = schema.safeParse(envelope.success ? envelope.data.result : undefined);
    if (!response.success) throw new ApiError(502, 'Fastrr sandbox did not return a valid result');
    return response.data;
  }

  return {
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
      const requestedId = z.string().min(1).max(128).parse(orderId);
      const order = await post('/api/v1/custom-platform-order/details', { order_id: requestedId }, orderResult);
      if (order.order_id !== requestedId) throw new ApiError(502, 'Fastrr sandbox order ID does not match the request');
      return order;
    }
  };
}
