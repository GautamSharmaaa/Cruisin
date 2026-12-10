import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { redis } from '../config/redis.js';
import { ApiError } from '../utils/api-error.js';
import { createFastrrCheckoutClient } from './fastrr-checkout-client.js';

const challengeLifetime = 300;
const nationalPhone = /^[6-9]\d{9}$/;
const challengeSchema = z.object({ phone: z.string().regex(nationalPhone), providerToken: z.string().min(1) });
const challengeKey = (id: string): string => 'fastrr:login:challenge:' + id;

export const fastrrLoginEnabled = (): boolean => Boolean(
  env.APP_ENV === 'production' && env.FASTRR_LOGIN_ENABLED && env.FASTRR_API_KEY && env.FASTRR_API_SECRET
);

const client = () => {
  if (!fastrrLoginEnabled() || !env.FASTRR_API_KEY || !env.FASTRR_API_SECRET) throw new ApiError(404, 'Shiprocket Login is unavailable');
  return createFastrrCheckoutClient({ apiKey: env.FASTRR_API_KEY, apiSecret: env.FASTRR_API_SECRET });
};

export const FastrrLoginService = {
  async request(phone: string): Promise<{ challengeId: string }> {
    const provider = client();
    const rate = await redis.incrementWithExpiry('fastrr:login:phone:' + phone, 900);
    if (rate.totalHits > 3 || !await redis.setIfAbsent('fastrr:login:cooldown:' + phone, '1', 60)) {
      throw new ApiError(429, 'Please wait before requesting another Shiprocket code');
    }
    const response = await provider.requestLoginOtp(phone);
    const challengeId = randomUUID();
    await redis.set(challengeKey(challengeId), JSON.stringify({ phone, providerToken: response.token }), 'EX', challengeLifetime);
    return { challengeId };
  },

  async verify(challengeId: string, otp: string): Promise<string> {
    const provider = client();
    const stored = await redis.get(challengeKey(challengeId));
    if (!stored) throw new ApiError(400, 'This sign-in code expired. Request a new one');
    const challenge = challengeSchema.parse(JSON.parse(stored));
    const attempts = await redis.incrementWithExpiry('fastrr:login:attempts:' + challengeId, challengeLifetime);
    if (attempts.totalHits > 5) throw new ApiError(429, 'Too many attempts. Request a new code');
    const lock = 'fastrr:login:verify:' + challengeId;
    if (!await redis.setIfAbsent(lock, '1', 35)) throw new ApiError(409, 'A sign-in check is already in progress');
    try {
      const result = await provider.verifyLoginOtp(challenge.providerToken, otp);
      const phone = result.phone.trim().replace(/^(?:\+91|91)(?=[6-9]\d{9}$)/, '');
      if (phone !== challenge.phone || (result.country_code != null && String(result.country_code).replace(/^\+/, '') !== '91')) {
        throw new ApiError(401, 'Shiprocket could not verify this phone');
      }
      if (await redis.del(challengeKey(challengeId)) !== 1) throw new ApiError(400, 'This sign-in code expired. Request a new one');
      return '+91' + phone;
    } finally {
      await redis.del(lock);
    }
  }
};
