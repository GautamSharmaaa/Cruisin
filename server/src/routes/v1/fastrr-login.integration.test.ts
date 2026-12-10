import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthProviderModel } from '../../models/auth-provider.model.js';
import { UserModel } from '../../models/user.model.js';
import { UserSessionModel } from '../../models/user-session.model.js';
import { SecurityEventModel } from '../../models/security-event.model.js';

const remote = vi.hoisted(() => ({
  requestLoginOtp: vi.fn(async (_phone: string) => ({ token: 'test-shiprocket-request' })),
  verifyLoginOtp: vi.fn<(token: string, otp: string) => Promise<{phone: string; country_code?: string}>>()
}));
vi.mock('../../services/fastrr-checkout-client.js', () => ({ createFastrrCheckoutClient: () => remote }));

Object.assign(process.env, {
  APP_ENV: 'development', CLIENT_URL: 'http://localhost:3000',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32),
  RAZORPAY_KEY_ID: 'rzp_test_fastrr_login', RAZORPAY_KEY_SECRET: 'test', SENDGRID_API_KEY: 'test'
});
const app = express();
const phones = ['6000000101', '6000000102', '6000000103', '6000000104'];
const prefix = '/api/v1/auth/fastrr';
let redis: typeof import('../../config/redis.js').redis;

beforeAll(async () => {
  const { env } = await import('../../config/env.js');
  ({ redis } = await import('../../config/redis.js'));
  const { authRouter } = await import('./auth.routes.js');
  const { errorHandler } = await import('../../middleware/error.middleware.js');
  Object.assign(env, { APP_ENV: 'production', FASTRR_LOGIN_ENABLED: true, FASTRR_API_KEY: 'test', FASTRR_API_SECRET: 'test' });
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/v1/auth', authRouter);
  app.use(errorHandler);
  await mongoose.connect(process.env.MONGODB_URI!);
  await Promise.all([UserModel.init(), AuthProviderModel.init(), UserSessionModel.init(), SecurityEventModel.init()]);
});

afterAll(async () => {
  const numbers = phones.map(phone => '+91' + phone);
  if (mongoose.connection.readyState === 1) {
    const users = await UserModel.find({ phone: { $in: numbers } }).select('_id').lean();
    const filter = { user: { $in: users.map(user => user._id) } };
    await Promise.all([
      UserSessionModel.deleteMany(filter), AuthProviderModel.deleteMany(filter),
      SecurityEventModel.deleteMany(filter), UserModel.deleteMany({ phone: { $in: numbers } })
    ]);
    await mongoose.disconnect();
  }
  if (redis) {
    await redis.del(phones.flatMap(phone => ['fastrr:login:phone:' + phone, 'fastrr:login:cooldown:' + phone]));
    await redis.quit();
  }
});

const origin = 'http://localhost:3000';
describe('Shiprocket OTP sign-in', () => {
  it('creates a Cruisin customer after verification, issues a session, and consumes the challenge', async () => {
    const phone = phones[0]!;
    const agent = request.agent(app);
    remote.verifyLoginOtp.mockResolvedValue({ phone, country_code: '91' });
    await agent.post(prefix + '/request').set('Origin', 'https://other.example').send({ phone }).expect(403);
    const start = await agent.post(prefix + '/request').set('Origin', origin).send({ phone }).expect(200);
    expect(start.body.data).toBeNull();
    expect(await UserModel.exists({ phone: '+91' + phone })).toBeNull();
    const result = await agent.post(prefix + '/verify').set('Origin', origin).send({ otp: '123456' }).expect(200);
    expect(result.body.data.user).toMatchObject({ phone: '+91' + phone, role: 'customer' });
    expect(result.body.data).toHaveProperty('accessToken');
    expect(result.headers['set-cookie']).toEqual(expect.arrayContaining([expect.stringMatching(/^refreshToken=/)]));
    expect(await AuthProviderModel.findOne({ provider: 'fastrr', providerPhone: '+91' + phone }).lean()).toMatchObject({
      user: new mongoose.Types.ObjectId(result.body.data.user.id), isVerified: true
    });
    await agent.post(prefix + '/verify').set('Origin', origin).send({ otp: '123456' }).expect(400);
  });

  it('links to an existing verified customer and preserves their identity', async () => {
    const phone = phones[1]!;
    const user = await UserModel.create({ name: 'Existing Customer', phone: '+91' + phone, phoneVerifiedAt: new Date(), email: 'fastrr-qa-existing@example.invalid', passwordHash: 'test' });
    remote.verifyLoginOtp.mockResolvedValue({ phone });
    const agent = request.agent(app);
    await agent.post(prefix + '/request').set('Origin', origin).send({ phone }).expect(200);
    const result = await agent.post(prefix + '/verify').set('Origin', origin).send({ otp: '1234' }).expect(200);
    expect(result.body.data.user).toMatchObject({ id: user.id, email: user.email, name: user.name });
  });

  it('refuses staff accounts and rejects a phone that differs from the challenge', async () => {
    const phone = phones[2]!;
    const user = await UserModel.create({ name: 'Existing Staff', role: 'admin', phone: '+91' + phone, phoneVerifiedAt: new Date(), email: 'fastrr-qa-staff@example.invalid', passwordHash: 'test' });
    const agent = request.agent(app);
    await agent.post(prefix + '/request').set('Origin', origin).send({ phone }).expect(200);
    remote.verifyLoginOtp.mockResolvedValueOnce({ phone: phones[3]! });
    await agent.post(prefix + '/verify').set('Origin', origin).send({ otp: '123456' }).expect(401);
    remote.verifyLoginOtp.mockResolvedValueOnce({ phone });
    await agent.post(prefix + '/verify').set('Origin', origin).send({ otp: '123456' }).expect(409);
    expect(await AuthProviderModel.exists({ user: user._id, provider: 'fastrr' })).toBeNull();
  });
});
