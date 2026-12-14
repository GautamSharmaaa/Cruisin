// Governed by .rules v1.0
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

Object.assign(process.env, {
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  CLOUDINARY_CLOUD_NAME: 'test',
  CLOUDINARY_API_KEY: 'test',
  CLOUDINARY_API_SECRET: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_fixture',
  RAZORPAY_KEY_SECRET: 'test',
  STRIPE_SECRET_KEY: 'test',
  STRIPE_WEBHOOK_SECRET: 'test',
  SENDGRID_API_KEY: 'test'
});

const email = 'security-event-qa@example.test';
const password = 'Synthetic-Password-1!';

let AuthService: typeof import('./auth.service.js').AuthService;
let UserModel: typeof import('../models/user.model.js').UserModel;
let SecurityEventModel: typeof import('../models/security-event.model.js').SecurityEventModel;
let disconnectRedis: () => Promise<unknown>;

const removeFixtures = async (): Promise<void> => {
  const users = await UserModel.find({ email }).select('_id').lean();
  await SecurityEventModel.deleteMany({ user: { $in: users.map(user => user._id) } });
  await UserModel.deleteMany({ email });
};

beforeAll(async () => {
  ({ AuthService } = await import('./auth.service.js'));
  ({ UserModel } = await import('../models/user.model.js'));
  ({ SecurityEventModel } = await import('../models/security-event.model.js'));
  const { redis } = await import('../config/redis.js');
  disconnectRedis = async () => redis.quit();
  if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGODB_URI!);
  await removeFixtures();
});

afterAll(async () => {
  await removeFixtures();
  await disconnectRedis();
  await mongoose.disconnect();
});

describe('sign-in security events', () => {
  it('stores the request user agent, truncated to 512 characters', async () => {
    const user = await UserModel.create({
      name: 'Security Event QA',
      email,
      passwordHash: await bcrypt.hash(password, 4),
      isVerified: true
    });

    await AuthService.login({ email, password }, { ipAddress: '127.0.0.1', userAgent: 'a'.repeat(600) });

    const event = await SecurityEventModel.findOne({ user: user._id, type: 'email_login' }).lean();
    expect(event?.userAgent).toBe('a'.repeat(512));
  });
});
