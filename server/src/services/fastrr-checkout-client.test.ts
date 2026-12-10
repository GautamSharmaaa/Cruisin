import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFastrrCheckoutClient } from './fastrr-checkout-client.js';

const { create, post } = vi.hoisted(() => {
  const post = vi.fn();
  return { create: vi.fn(() => ({ post })), post };
});
vi.mock('axios', () => ({
  default: { create, isAxiosError: () => false }
}));

const client = createFastrrCheckoutClient({ apiKey: 'test-key', apiSecret: 'test-secret' });
const input = {
  items: [{ variantId: 12345678901234, quantity: 2 }],
  merchantReference: 'checkout-instance-1',
  redirectUrl: 'https://cruisin.example/checkout/finish',
  discount: { couponCode: 'EXAMPLE', amount: 89.9 }
};

beforeEach(() => post.mockReset());

describe('Fastrr checkout client', () => {
  it('signs the exact transmitted body and sends a numeric catalog ID as a string in the checkout request', async () => {
    const result = { token: 'test-token', expires_at: '2026-12-09T12:00:00Z', data: { order_id: 'test-order' } };
    post.mockResolvedValue({ data: { ok: true, result } });

    await expect(client.createSession(input)).resolves.toEqual(result);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      baseURL: 'https://checkout-api.shiprocket.com',
      maxRedirects: 0
    }));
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

  it('uses the Shiprocket OTP and customer tokens with address sharing disabled', async () => {
    post.mockResolvedValueOnce({ data: { ok: true, result: { token: 'challenge' } } });
    post.mockResolvedValueOnce({ data: { ok: true, result: { authorised_customer_token: 'customer-token' } } });
    post.mockResolvedValueOnce({ data: { ok: true, result: { phone: '6000000101', addresses: [] } } });

    await expect(client.requestLoginOtp('6000000101')).resolves.toEqual({ token: 'challenge' });
    await expect(client.verifyLoginOtp('challenge', '1234')).resolves.toEqual({ phone: '6000000101' });
    const [path, body, configuration] = post.mock.calls[0]!;
    expect(path).toBe('/api/v1/access-token/s2s-login/initiate');
    expect(JSON.parse(body)).toEqual({ country_code: '91', phone: '6000000101', modes: ['SMS'], timestamp: expect.any(String) });
    expect(configuration.headers['X-Api-HMAC-SHA256']).toBe(createHmac('sha256', 'test-secret').update(body).digest('base64'));
    expect(post.mock.calls.slice(1)).toEqual([
      ['/api/v1/access-token/s2s-login/verify', JSON.stringify({ token: 'challenge', otp: '1234', user_address_consent: false }), { headers: { 'Content-Type': 'application/json' } }],
      ['/api/v1/customer-data', JSON.stringify({ token: 'customer-token' }), { headers: { 'Content-Type': 'application/json' } }]
    ]);
  });

  it('rejects an order Details response for a different order', async () => {
    post.mockResolvedValue({ data: { ok: true, result: { order_id: 'another-order', status: 'SUCCESS' } } });
    await expect(client.fetchOrder('requested-order')).rejects.toMatchObject({ statusCode: 502 });
  });
});
