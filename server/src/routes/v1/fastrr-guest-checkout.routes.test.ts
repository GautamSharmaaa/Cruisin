import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.CLIENT_URL = 'http://localhost:3000';
process.env.ADMIN_URL = 'http://localhost:3001';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27983/cruisin-sync-order-analytics-tests';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6390';
process.env.JWT_ACCESS_SECRET = 'a'.repeat(32);
process.env.JWT_REFRESH_SECRET = 'b'.repeat(32);
process.env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
process.env.RAZORPAY_KEY_SECRET = 'test';
process.env.SENDGRID_API_KEY = 'test';

const services = vi.hoisted(() => ({
  startFastrrGuest: vi.fn(),
  claimFastrrGuest: vi.fn(),
  fastrrCheckoutLogin: vi.fn()
}));
vi.mock('../../services/order.service.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/order.service.js')>();
  return { ...original, OrderService: { ...original.OrderService, startFastrrGuest: services.startFastrrGuest, claimFastrrGuest: services.claimFastrrGuest } };
});
vi.mock('../../services/auth.service.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/auth.service.js')>();
  return { ...original, AuthService: { ...original.AuthService, fastrrCheckoutLogin: services.fastrrCheckoutLogin } };
});
vi.mock('../../middleware/rate-limit.middleware.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../middleware/rate-limit.middleware.js')>();
  const pass = (_req: unknown, _res: unknown, next: () => void): void => next();
  return { ...original, fastrrGuestCheckoutLimiter: pass, fastrrGuestClaimLimiter: pass };
});
vi.mock('../../services/meta-attribution.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/meta-attribution.js')>();
  return { ...original, captureMetaCheckout: vi.fn(async () => undefined) };
});

const orderId = '0123456789abcdef01234567';
const claim = 'C'.repeat(43);
let app: express.Express;

beforeAll(async () => {
  const [{ fastrrCheckoutRouter }, { errorHandler }] = await Promise.all([
    import('./fastrr-checkout.routes.js'),
    import('../../middleware/error.middleware.js')
  ]);
  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/v1/fastrr/checkout', fastrrCheckoutRouter);
  app.use(errorHandler);
});

beforeEach(() => {
  services.startFastrrGuest.mockReset();
  services.claimFastrrGuest.mockReset();
  services.fastrrCheckoutLogin.mockReset();
});

describe('signed-out Fastrr checkout routes', () => {
  it('keeps the sign-in claim in an httpOnly cookie, never in the response body', async () => {
    services.startFastrrGuest.mockResolvedValue({ orderId, state: 'pending', token: 'guest-token', claim });
    const response = await request(app).post('/api/v1/fastrr/checkout/guest-session')
      .set('x-device-fingerprint', 'guest-browser-123')
      .send({ idempotencyKey: '11111111-1111-4111-8111-111111111111', expectedCartVersion: 2 });
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ orderId, state: 'pending', token: 'guest-token' });
    expect(JSON.stringify(response.body)).not.toContain(claim);
    const cookie = String(response.headers['set-cookie']);
    expect(cookie).toContain('fastrrCheckoutClaim=' + claim);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Path=/api/v1/fastrr/checkout');
    expect(services.startFastrrGuest).toHaveBeenCalledWith('guest-browser-123', undefined, expect.objectContaining({ expectedCartVersion: 2 }), expect.any(String));
  });

  it('needs the guest bag ID', async () => {
    const response = await request(app).post('/api/v1/fastrr/checkout/guest-session')
      .send({ idempotencyKey: '11111111-1111-4111-8111-111111111111', expectedCartVersion: 2 });
    expect(response.status).toBe(400);
    expect(services.startFastrrGuest).not.toHaveBeenCalled();
  });

  it('reports status without a sign-in until the order is linked to a customer', async () => {
    services.claimFastrrGuest.mockResolvedValue({ orderId, state: 'pending' });
    const response = await request(app).post(`/api/v1/fastrr/checkout/guest/${orderId}/claim`).set('Cookie', 'fastrrCheckoutClaim=' + claim);
    expect(response.body.data).toEqual({ orderId, state: 'pending', signedIn: false });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(services.fastrrCheckoutLogin).not.toHaveBeenCalled();
  });

  it('signs the claiming browser in and clears the claim', async () => {
    services.claimFastrrGuest.mockResolvedValue({ orderId, state: 'confirmed', customerId: 'customer-1' });
    services.fastrrCheckoutLogin.mockResolvedValue({ user: { id: 'customer-1', name: 'Guest' }, tokens: { accessToken: 'access', refreshToken: 'refresh' } });
    const response = await request(app).post(`/api/v1/fastrr/checkout/guest/${orderId}/claim`).set('Cookie', 'fastrrCheckoutClaim=' + claim);
    expect(response.body.data).toEqual({ orderId, state: 'confirmed', signedIn: true, user: { id: 'customer-1', name: 'Guest' }, accessToken: 'access' });
    expect(services.claimFastrrGuest).toHaveBeenCalledWith(orderId, claim);
    const cookies = String(response.headers['set-cookie']);
    expect(cookies).toContain('refreshToken=refresh');
    expect(cookies).toMatch(/fastrrCheckoutClaim=;/);
  });

  it('refuses a claim without the cookie', async () => {
    const response = await request(app).post(`/api/v1/fastrr/checkout/guest/${orderId}/claim`);
    expect(response.status).toBe(404);
    expect(services.claimFastrrGuest).not.toHaveBeenCalled();
  });
});
