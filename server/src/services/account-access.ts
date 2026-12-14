// Governed by .rules v1.0
import type { Types } from 'mongoose';
import bcrypt from 'bcryptjs';
import { redis } from '../config/redis.js';
import { AuthProviderModel } from '../models/auth-provider.model.js';
import { UserModel } from '../models/user.model.js';
import { UserSessionModel } from '../models/user-session.model.js';
import { ApiError } from '../utils/api-error.js';
import { randomToken, sha256 } from '../utils/generate-token.js';

interface AccountState {
  isActive?: boolean | null;
  status?: string | null;
  deletedAt?: Date | null;
}

interface Account extends AccountState {
  _id: unknown;
  emailVerifiedAt?: Date | null;
  phoneVerifiedAt?: Date | null;
  whatsappVerifiedAt?: Date | null;
}

export const isDeletedAccount = (account: AccountState): boolean => account.status === 'deleted' || Boolean(account.deletedAt);

export const canSignIn = (account: AccountState): boolean => (
  account.isActive !== false && account.status !== 'suspended' && !isDeletedAccount(account)
);

export const assertCanSignIn = (account: AccountState): void => {
  if (!canSignIn(account)) throw new ApiError(403, 'This account is not available. Please contact support.');
};

export const hasProvenPhone = (account: Account): boolean => Boolean(account.phoneVerifiedAt || account.whatsappVerifiedAt);

const signedOutKey = (userId: string): string => 'auth:signed-out:' + userId;

/** Signs an account out everywhere, including access tokens that have not expired yet. */
export const endAllSessions = async (userId: string): Promise<void> => {
  const sessions = await UserSessionModel.find({ user: userId, revokedAt: { $exists: false } }).select('+refreshTokenHash').lean();
  await UserSessionModel.updateMany({ user: userId, revokedAt: { $exists: false } }, { revokedAt: new Date() });
  if (sessions.length > 0) await redis.del(sessions.map((session) => 'refresh:' + userId + ':' + session.refreshTokenHash));
  await redis.set(signedOutKey(userId), String(Math.floor(Date.now() / 1000)), 'EX', 24 * 60 * 60);
};

/** Whether this token was issued before its account was last signed out everywhere. */
export const signedOutSince = async (userId: string, issuedAt: number | undefined): Promise<boolean> => {
  // Access tokens are short lived, so an unreachable store must not sign everyone out.
  const signedOutAt = await redis.get(signedOutKey(userId)).catch(() => null);
  return Boolean(signedOutAt) && (issuedAt ?? 0) < Number(signedOutAt);
};

/** Frees the phone and sign-in links of a deleted account, so its owner can start again. */
export const releaseDeletedIdentity = async (account: Account): Promise<void> => {
  await Promise.all([
    UserModel.updateOne({ _id: account._id }, { $unset: { phone: 1, whatsappNumber: 1, phoneVerifiedAt: 1, whatsappVerifiedAt: 1 } }),
    AuthProviderModel.deleteMany({ user: account._id as Types.ObjectId })
  ]);
};

/**
 * Whoever registered an address that was never confirmed has not shown it was theirs. Before its owner
 * gets the account, drop the password, sessions and sign-in links set up by anyone else.
 */
export const takeOverUnprovenAccount = async (account: Account, keepProviderUserId?: string): Promise<void> => {
  const userId = String(account._id);
  await endAllSessions(userId);
  await AuthProviderModel.deleteMany({ user: userId, ...(keepProviderUserId ? { providerUserId: { $ne: keepProviderUserId } } : {}) });
  await UserModel.updateOne(
    { _id: userId },
    { passwordHash: await bcrypt.hash(randomToken(), 12), emailVerifiedAt: new Date(), isVerified: true, status: 'active' }
  );
};

/** Removes an unconfirmed address from a phone account, which stays with whoever holds the phone. */
export const detachUnprovenEmail = async (account: Account): Promise<void> => {
  const userId = String(account._id);
  await UserModel.updateOne({ _id: userId }, { email: 'detached-' + userId + '@phone.cruisin.local' });
  await AuthProviderModel.deleteMany({ user: userId, provider: 'email' });
};

/** An emailed link is only good for the address it was sent to. */
export const emailLinkValue = (userId: string, email: string): string => userId + ':' + sha256(email);
export const readEmailLink = (value: string): { userId: string; matches: (email: string) => boolean } => {
  const [userId = '', emailHash] = value.split(':');
  return { userId, matches: (email) => !emailHash || sha256(email) === emailHash };
};
