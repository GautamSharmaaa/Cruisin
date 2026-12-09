import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFastrrSandboxClient } from './fastrr-checkout-client.js';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('axios', () => ({
  default: { create: () => ({ post }), isAxiosError: () => false }
}));

const client = createFastrrSandboxClient({ apiKey: 'test-key', apiSecret: 'test-secret' });
const input = {
  items: [{ variantId: 12345678901234, quantity: 2 }],
  merchantReference: 'checkout-instance-1',
  redirectUrl: 'https://cruisin.example/checkout/finish',
  discount: { couponCode: 'EXAMPLE', amount: 89.9 }
};

beforeEach(() => post.mockReset());

describe('Fastrr sandbox client', () => {
  it('signs the exact transmitted body and sends a numeric catalog ID as a string in the checkout request', async () => {
    const result = { token: 'test-token', expires_at: '2026-12-09T12:00:00Z', data: { order_id: 'test-order' } };
    post.mockResolvedValue({ data: { ok: true, result } });

    await expect(client.createSession(input)).resolves.toEqual(result);
    const [path, body, config] = post.mock.calls[0]!;
    expect(path).toBe('/api/v1/access-token/checkout');
    expect(config.headers).toMatchObject({
      'X-Api-Key': 'test-key',
      'X-Api-HMAC-SHA256': createHmac('sha256', 'test-secret').update(body).digest('base64')
    });
    expect(JSON.parse(body)).toMatchObject({
      cart_data: {
        items: [{ variant_id: '12345678901234', quantity: 2 }],
        cart_discount: { coupon_code: 'EXAMPLE', amount: 89.9 },
        custom_attributes: { cruisin_reference: 'checkout-instance-1' },
        mobile_app: false
      },
      redirect_url: input.redirectUrl,
      timestamp: expect.any(String)
    });
  });

  it('rejects an order Details response for a different order', async () => {
    post.mockResolvedValue({ data: { ok: true, result: { order_id: 'another-order', status: 'SUCCESS' } } });
    await expect(client.fetchOrder('requested-order')).rejects.toMatchObject({ statusCode: 502 });
  });
});
