// Governed by .rules v1.0
import bcrypt from 'bcryptjs';
import type { ClientSession } from 'mongoose';
import { AuthProviderModel } from '../models/auth-provider.model.js';
import { UserModel } from '../models/user.model.js';
import { ApiError } from '../utils/api-error.js';
import { randomToken, sha256 } from '../utils/generate-token.js';

export const phoneEmail = (phone: string): string => 'phone-' + sha256(phone).slice(0, 24) + '@phone.cruisin.local';

// Fastrr reports Indian mobile numbers without a country code.
export const fastrrVerifiedPhone = (value: string | null | undefined): string | undefined => {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return '+91' + digits;
  if (/^91[6-9]\d{9}$/.test(digits)) return '+' + digits;
  return undefined;
};

/**
 * Finds or creates the customer for a phone that Shiprocket has verified with a one-time code.
 * Throws 409 when the phone cannot safely be matched to one active customer account.
 */
export const findOrCreateFastrrCustomer = async (phone: string, session?: ClientSession | null) => {
  const email = phoneEmail(phone);
  const providerKey = { provider: 'fastrr', providerPhone: phone } as const;
  const linked = await AuthProviderModel.findOne(providerKey).session(session ?? null);
  const candidates = await UserModel.find({
    $or: [{ phone }, { whatsappNumber: phone }, { email }, ...(linked ? [{ _id: linked.user }] : [])]
  }).limit(2).session(session ?? null);
  const existing = candidates[0];
  if (linked && (!linked.isVerified || !existing || String(linked.user) !== String(existing._id))) {
    throw new ApiError(409, 'Sign in using your existing Cruisin method');
  }
  if (candidates.length > 1 || (existing && (
    existing.role !== 'customer' || !existing.isActive || existing.status !== 'active' ||
    existing.deletedAt || (existing.phone !== phone && existing.whatsappNumber !== phone) ||
    (!linked && !(existing.phone === phone && existing.phoneVerifiedAt) &&
      !(existing.whatsappNumber === phone && existing.whatsappVerifiedAt))
  ))) throw new ApiError(409, 'Sign in using your existing Cruisin method');

  const now = new Date();
  const record = existing ?? new UserModel({
    name: 'Cruisin Member', email, phone, phoneVerifiedAt: now,
    isVerified: true, status: 'active', passwordHash: await bcrypt.hash(randomToken(), 12)
  });
  record.lastLogin = now;
  await record.save({ session });
  if (!linked) {
    await AuthProviderModel.create([{ ...providerKey, user: record._id, isVerified: true, linkedAt: now }], { session });
  }
  return record;
};

/** The customer a Fastrr order belongs to, or undefined when the phone needs a person to look at it. */
export const fastrrCheckoutCustomer = async (rawPhone: string | null | undefined, session?: ClientSession | null): Promise<string | undefined> => {
  const phone = fastrrVerifiedPhone(rawPhone);
  if (!phone) return undefined;
  try {
    return String((await findOrCreateFastrrCustomer(phone, session))._id);
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 409) return undefined;
    throw error;
  }
};
