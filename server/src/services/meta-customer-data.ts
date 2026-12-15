// Governed by .rules v1.0
import { createHash } from 'node:crypto';
import type { MetaCustomerSignals } from '../models/meta-conversion.model.js';

// Hashed customer keys for Meta's Conversions API, normalised the way Meta's
// customer information parameters ask before hashing. Callers attach these only
// to events whose consent record is active; nothing here checks consent.

export type MetaCustomerKeys = Pick<MetaCustomerSignals, 'em' | 'ph' | 'fn' | 'ln' | 'ct' | 'st' | 'zp' | 'country' | 'external_id'>;

export interface MetaCustomerDetails {
  emails?: Array<string | null | undefined>;
  /** Already-hashed emails, such as the one Fastrr reported, kept until the Purchase is queued. */
  emailHashes?: Array<string | null | undefined>;
  phones?: Array<string | null | undefined>;
  names?: Array<string | null | undefined>;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  externalIds?: Array<string | null | undefined>;
}

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const hashedValue = /^[a-f0-9]{64}$/;
/** The name every account starts with before the shopper gives theirs. */
const placeholderNames = new Set(['cruisin member']);
const letters = (value: string): string => value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}]/gu, '');

/** Trimmed and lowercased; Cruisin's own placeholder and reserved domains are not real addresses. */
export const normalizeMetaEmail = (email?: string | null): string | undefined => {
  const value = email?.trim().toLowerCase();
  if (!value || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || /\.(local|invalid|test|example)$/.test(value)) return undefined;
  return value;
};

/** Digits only with the country code and no leading zeros; a 10-digit Indian mobile number gets 91. */
export const normalizeMetaPhone = (phone?: string | null): string | undefined => {
  const digits = (phone ?? '').replace(/\D/g, '').replace(/^0+/, '');
  if (/^[6-9]\d{9}$/.test(digits)) return '91' + digits;
  if (/^91\d{10}$/.test(digits)) return /^91[6-9]/.test(digits) ? digits : undefined;
  return /^[1-9]\d{10,14}$/.test(digits) ? digits : undefined;
};

/** First and last name from a full name: lowercase letters only, accents kept in UTF-8. */
export const splitMetaName = (name?: string | null): { fn?: string; ln?: string } => {
  const raw = name?.trim().replace(/\s+/g, ' ') ?? '';
  if (!raw || placeholderNames.has(raw.toLowerCase())) return {};
  const parts = raw.split(' ').map(letters).filter(Boolean);
  if (!parts.length) return {};
  return { fn: parts[0], ...(parts.length > 1 ? { ln: parts[parts.length - 1] } : {}) };
};

/** Cities and states outside the US: lowercase, no punctuation, special characters or spaces. */
export const normalizeMetaPlace = (value?: string | null): string | undefined => letters(value ?? '') || undefined;

export const normalizeMetaPostalCode = (value?: string | null, country?: string): string | undefined => {
  const code = (value ?? '').toLowerCase().replace(/[\s-]/g, '');
  if (country === 'in') return /^[1-9]\d{5}$/.test(code) ? code : undefined;
  return /^[a-z0-9]{3,10}$/.test(code) ? code : undefined;
};

const countryNames: Record<string, string> = { india: 'in', ind: 'in', bharat: 'in' };
/** ISO 3166-1 alpha-2 in lowercase. */
export const normalizeMetaCountry = (value?: string | null): string | undefined => {
  const name = (value ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (countryNames[name]) return countryNames[name];
  return /^[a-z]{2}$/.test(name) ? name : undefined;
};

export const hashMetaEmail = (email?: string | null): string | undefined => {
  const value = normalizeMetaEmail(email);
  return value ? sha256(value) : undefined;
};

/** A browser-scoped ID derived from the consent record, so it exists only while consent does. */
export const metaBrowserExternalId = (consentRef: string): string => 'browser:' + consentRef;

const unique = (values: Array<string | undefined>): string[] | undefined => {
  const kept = [...new Set(values.filter((value): value is string => Boolean(value)))];
  return kept.length ? kept : undefined;
};
const hashed = (values: Array<string | undefined>): string[] | undefined => unique(values.map(value => value ? sha256(value) : undefined));

export const metaCustomerKeys = (details: MetaCustomerDetails): MetaCustomerKeys => {
  const country = normalizeMetaCountry(details.country);
  const names = (details.names ?? []).map(splitMetaName);
  const keys: MetaCustomerKeys = {
    em: unique([
      ...(details.emails ?? []).map(hashMetaEmail),
      ...(details.emailHashes ?? []).map(value => value && hashedValue.test(value) ? value : undefined)
    ]),
    ph: hashed((details.phones ?? []).map(normalizeMetaPhone)),
    fn: hashed(names.map(name => name.fn)),
    ln: hashed(names.map(name => name.ln)),
    ct: hashed([normalizeMetaPlace(details.city)]),
    st: hashed([normalizeMetaPlace(details.state)]),
    zp: hashed([normalizeMetaPostalCode(details.postalCode, country)]),
    country: hashed([country]),
    external_id: hashed((details.externalIds ?? []).map(value => value?.trim() || undefined))
  };
  return Object.fromEntries(Object.entries(keys).filter(([, value]) => value)) as MetaCustomerKeys;
};
