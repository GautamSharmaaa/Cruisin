import bcrypt from 'bcryptjs';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RequestHandler } from 'express';
import { AuthProviderModel } from '../models/auth-provider.model.js';
import { CouponModel } from '../models/coupon.model.js';
import { CouponUsageCounterModel } from '../models/coupon-usage-counter.model.js';
import { OrderModel } from '../models/order.model.js';
import { OtpModel } from '../models/otp.model.js';
import { UserModel } from '../models/user.model.js';

const mail = vi.hoisted(() => ({ sent: [] as Array<{ to: string; text: string }> }));
vi.mock('../utils/send-email.js', () => ({ sendEmail: vi.fn(async (message: { to: string; text: string }) => { mail.sent.push(message); }) }));

Object.assign(process.env, {
  APP_ENV: 'development',
  JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), SENDGRID_API_KEY: 'test'
});

let AuthService: typeof import('./auth.service.js').AuthService;
let UserService: typeof import('./user.service.js').UserService;
let requireAuth: RequestHandler;
let couponUsesForCustomer: typeof import('./coupon-redemption.service.js').couponUsesForCustomer;

const run = Date.now().toString(36);
let counter = 0;
const unique = (label: string) => `${label}-${run}-${++counter}`;
const address = (label: string) => `${unique(label)}@security.example`;
const phoneNumber = () => '+9198' + String(Math.floor(10_000_000 + Math.random() * 89_999_999));
const google = (email: string, sub = unique('sub')) => ({ providerUserId: sub, email, name: 'Google Person' });
const nextSecond = () => new Promise(resolve => setTimeout(resolve, 1_100));

const allowed = async (accessToken: string): Promise<boolean> => {
  let failure: unknown;
  await requireAuth({ headers: { authorization: 'Bearer ' + accessToken } } as never, {} as never, ((error?: unknown) => { failure = error; }) as never);
  return !failure;
};

const otpFor = async (phone: string, code: string, purpose: 'login' | 'link_account' | 'verify_phone' | 'reset_password' = 'login') => {
  const request = await OtpModel.create({ phone, channel: 'whatsapp', purpose, otpHash: await bcrypt.hash(code, 4), expiresAt: new Date(Date.now() + 300_000) });
  return String(request._id);
};

const phoneAccount = async () => {
  const phone = phoneNumber();
  const { user, tokens } = await AuthService.verifyOtp({ requestId: await otpFor(phone, '111111'), otp: '111111' });
  return { id: user.id, phone, tokens };
};

beforeAll(async () => {
  ({ AuthService } = await import('./auth.service.js'));
  ({ UserService } = await import('./user.service.js'));
  ({ requireAuth } = await import('../middleware/auth.middleware.js'));
  ({ couponUsesForCustomer } = await import('./coupon-redemption.service.js'));
  await mongoose.connect(process.env.MONGODB_URI!);
  await Promise.all([UserModel.init(), AuthProviderModel.init(), OtpModel.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
});

describe('removed staff lose access', () => {
  const admin = async () => {
    const email = address('admin');
    const user = await UserModel.create({ name: 'Admin', email, passwordHash: 'x', role: 'admin', isVerified: true, emailVerifiedAt: new Date(), status: 'active' });
    const identity = google(email);
    const { tokens } = await AuthService.adminGoogleLogin(identity);
    return { id: String(user._id), email, identity, tokens };
  };

  it('ends a demoted admin at once', async () => {
    const staff = await admin();
    expect(await allowed(staff.tokens.accessToken)).toBe(true);
    await nextSecond();
    await UserService.update(staff.id, { role: 'customer' }, 'superadmin');
    expect(await allowed(staff.tokens.accessToken)).toBe(false);
    await expect(AuthService.refresh(staff.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('takes the role from the account on refresh, not from the old token', async () => {
    const staff = await admin();
    await UserModel.updateOne({ _id: staff.id }, { role: 'customer' });
    const tokens = await AuthService.refresh(staff.tokens.refreshToken);
    const claims = JSON.parse(Buffer.from(tokens.accessToken.split('.')[1]!, 'base64url').toString()) as { role: string };
    expect(claims.role).toBe('customer');
  });

  it('keeps a deactivated admin out of every sign-in', async () => {
    const staff = await admin();
    const phone = phoneNumber();
    await UserModel.updateOne({ _id: staff.id }, { phone, phoneVerifiedAt: new Date() });
    await nextSecond();
    await UserService.update(staff.id, { isActive: false }, 'superadmin');
    expect(await allowed(staff.tokens.accessToken)).toBe(false);
    await expect(AuthService.refresh(staff.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    await expect(AuthService.adminGoogleLogin(staff.identity)).rejects.toMatchObject({ statusCode: 403 });
    await expect(AuthService.googleLogin(staff.identity)).rejects.toMatchObject({ statusCode: 403 });
    await expect(AuthService.googleLogin(google(staff.email))).rejects.toMatchObject({ statusCode: 403 });
    await expect(AuthService.verifyOtp({ requestId: await otpFor(phone, '222222'), otp: '222222' })).rejects.toMatchObject({ statusCode: 403 });
    expect((await UserModel.findById(staff.id))?.isActive).toBe(false);
  });

  it('does not mark a suspended customer active again', async () => {
    const identity = google(address('suspended'));
    const { user } = await AuthService.googleLogin(identity);
    await UserModel.updateOne({ _id: user.id }, { status: 'suspended' });
    await expect(AuthService.googleLogin(identity)).rejects.toMatchObject({ statusCode: 403 });
    expect((await UserModel.findById(user.id))?.status).toBe('suspended');
  });

  it('lets someone who deleted their account start a new one', async () => {
    const account = await phoneAccount();
    await AuthService.deleteMe(account.id);
    const again = await AuthService.verifyOtp({ requestId: await otpFor(account.phone, '333333'), otp: '333333' });
    expect(again.user.id).not.toBe(account.id);
    expect((await UserModel.findById(account.id))?.status).toBe('deleted');
  });

  it('keeps a used coupon used after its owner deletes the account and returns', async () => {
    const account = await phoneAccount();
    const code = unique('RETURNING').toUpperCase();
    const coupon = await CouponModel.create({ code, type: 'percentage', value: 10, validFrom: new Date(Date.now() - 60_000), validUntil: new Date(Date.now() + 600_000) });
    await OrderModel.collection.insertOne({ user: new Types.ObjectId(account.id), couponCode: code, orderStatus: 'delivered', paymentStatus: 'paid', orderNumber: unique('CR-CARRY'), checkoutIdempotencyKey: unique('key') });
    await AuthService.deleteMe(account.id);
    const again = await AuthService.verifyOtp({ requestId: await otpFor(account.phone, '666666'), otp: '666666' });
    expect(await couponUsesForCustomer(again.user.id, coupon)).toBe(1);
    await Promise.all([CouponModel.deleteOne({ _id: coupon._id }), OrderModel.collection.deleteMany({ couponCode: code }), CouponUsageCounterModel.deleteMany({ coupon: coupon._id })]);
  });
});

describe('an unconfirmed email cannot pull its owner into another account', () => {
  it('drops the password someone else registered before the owner signed in with Google', async () => {
    const email = address('victim');
    const planted = await AuthService.register({ name: 'Attacker', email, password: 'attacker-password-1' });
    const victim = await AuthService.googleLogin(google(email));
    expect(victim.user.id).toBe(planted.id);
    await expect(AuthService.login({ email, password: 'attacker-password-1' })).rejects.toMatchObject({ statusCode: 401 });
    expect((await UserModel.findById(planted.id))?.emailVerifiedAt).toBeTruthy();
  });

  it('gives the owner their own account when a phone account only claimed the address', async () => {
    const attacker = await phoneAccount();
    const email = address('claimed');
    await AuthService.updateMe(attacker.id, { email });
    const victim = await AuthService.googleLogin(google(email));
    expect(victim.user.id).not.toBe(attacker.id);
    expect((await UserModel.findById(attacker.id))?.email).toMatch(/@phone\.cruisin\.local$/);
  });

  it('keeps one account for a phone customer who confirmed their email', async () => {
    const customer = await phoneAccount();
    const email = address('confirmed');
    await AuthService.updateMe(customer.id, { email });
    await AuthService.verifyEmail(mail.sent.at(-1)!.text.match(/token=([^ &]+)/)![1]!);
    const signedIn = await AuthService.googleLogin(google(email));
    expect(signedIn.user.id).toBe(customer.id);
  });

  it('does not let an old confirmation link confirm a different address', async () => {
    const holder = await phoneAccount();
    await AuthService.updateMe(holder.id, { email: address('own') });
    const oldLink = mail.sent.at(-1)!.text.match(/token=([^ &]+)/)![1]!;
    await UserModel.updateOne({ _id: holder.id }, { email: address('someone-else') });
    await expect(AuthService.verifyEmail(oldLink)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('resets a password into the owner\'s own account, not the phone account that claimed it', async () => {
    const attacker = await phoneAccount();
    const email = address('reset');
    await AuthService.updateMe(attacker.id, { email });
    await AuthService.forgotPassword(email);
    await AuthService.resetPassword(mail.sent.at(-1)!.text.split(': ')[1]!, 'owner-password-1');
    const owner = await AuthService.login({ email, password: 'owner-password-1' });
    expect(owner.user.id).not.toBe(attacker.id);
  });

  it('leaves a returning Google customer\'s account alone', async () => {
    const identity = google(address('returning'));
    const first = await AuthService.googleLogin(identity);
    const second = await AuthService.googleLogin(identity);
    expect(second.user.id).toBe(first.user.id);
    expect(await allowed(first.tokens.accessToken)).toBe(true);
    await expect(AuthService.refresh(first.tokens.refreshToken)).resolves.toBeTruthy();
  });
});

describe('one-time codes', () => {
  it('compares no more than five guesses, however many arrive together', async () => {
    const requestId = await otpFor(phoneNumber(), '444444');
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => AuthService.verifyOtp({ requestId, otp: '000000' })));
    const compared = results.filter(result => result.status === 'rejected' && (result.reason as { statusCode: number }).statusCode === 400);
    expect(compared).toHaveLength(5);
    expect((await OtpModel.findById(requestId))?.attempts).toBe(5);
    await expect(AuthService.verifyOtp({ requestId, otp: '444444' })).rejects.toMatchObject({ statusCode: 429 });
  });

  it('accepts a correct code once', async () => {
    const requestId = await otpFor(phoneNumber(), '555555');
    const results = await Promise.allSettled([1, 2].map(() => AuthService.verifyOtp({ requestId, otp: '555555' })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  });
});
