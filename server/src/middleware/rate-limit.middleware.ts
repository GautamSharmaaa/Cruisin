// Governed by .rules v1.0
import { createHash } from 'node:crypto';
import rateLimit, { type Options } from 'express-rate-limit';
import { env } from '../config/env.js';
import { visitorKey } from '../utils/client-address.js';
import { RedisRateLimitStore } from '../services/redis-rate-limit.store.js';
import { ApiResponse } from '../utils/api-response.js';

const relaxedLimit = (limit: number): number => env.APP_ENV === 'development' ? limit * 10 : limit;
const store = (name: string): RedisRateLimitStore | undefined => env.APP_ENV === 'development'
  ? undefined
  : new RedisRateLimitStore(`rate-limit:${name}:`);

const limiter = (name: string, limit: number, message: string, options: Partial<Options> = {}) => rateLimit({
  windowMs: 60_000, limit: relaxedLimit(limit), store: store(name), standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req.ip),
  handler: (_req, res) => { res.status(429).json(new ApiResponse(null, message, ['Rate limit exceeded'])); },
  ...options
});

export const authLimiter = limiter('auth', 5, 'Too many authentication attempts');
/** Every open tab refreshes its sign-in, and the token itself cannot be guessed. */
export const refreshLimiter = limiter('refresh', 60, 'Too many authentication attempts');
/** Password guesses against one account, from any number of visitors. Successful sign-ins do not count. */
export const loginAccountLimiter = limiter('login-account', 10, 'Too many failed sign-in attempts for this account. Try again later.', {
  windowMs: 15 * 60_000,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => createHash('sha256').update(String((req.body as { email?: unknown } | undefined)?.email ?? '').trim().toLowerCase()).digest('hex')
});
export const otpRequestLimiter = limiter('otp-request', 5, 'Too many OTP requests');
/** Each code sent costs money, so there is also a ceiling across all visitors. */
export const otpRequestCeiling = limiter('otp-request-all', 60, 'Too many OTP requests', { keyGenerator: () => 'all' });
export const otpVerifyLimiter = limiter('otp-verify', 5, 'Too many OTP verification attempts');
export const uploadLimiter = limiter('upload', 10, 'Too many upload requests');
// Signed-out Fastrr checkout reserves stock, and its status page polls every few seconds.
export const fastrrGuestCheckoutLimiter = limiter('fastrr-guest', 20, 'Too many checkout attempts');
export const fastrrGuestClaimLimiter = limiter('fastrr-guest-claim', 60, 'Too many requests');
const isRead = (method: string): boolean => method === 'GET' || method === 'HEAD';
export const generalLimiter = limiter('general', 300, 'Too many requests', {
  // Images have their own limit, and the shop's page rendering is not one visitor.
  skip: (req) => isRead(req.method) && (Boolean(req.serverRender) || req.path.startsWith('/media/'))
});
export const mediaLimiter = limiter('media', 1200, 'Too many requests');


export const adminInsightLimiter = rateLimit({ windowMs: 60_000, limit: 5, store: store('admin-insights'), keyGenerator: (req) => visitorKey(req.ip), standardHeaders: true, legacyHeaders: false, handler: (_req, res) => { res.status(429).json(new ApiResponse(null, 'Too many insight requests', ['RATE_LIMITED'])); } });
