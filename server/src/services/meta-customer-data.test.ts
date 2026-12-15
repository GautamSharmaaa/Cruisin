import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashMetaEmail, metaBrowserExternalId, metaCustomerKeys, normalizeMetaCountry, normalizeMetaEmail, normalizeMetaPhone,
  normalizeMetaPlace, normalizeMetaPostalCode, splitMetaName
} from './meta-customer-data.js';

const hash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

describe('Meta customer data normalisation', () => {
  it('trims and lowercases email and drops placeholder addresses', () => {
    expect(normalizeMetaEmail('  John_Smith@Gmail.com ')).toBe('john_smith@gmail.com');
    expect(normalizeMetaEmail('phone-abc@phone.cruisin.local')).toBeUndefined();
    expect(normalizeMetaEmail('not an email')).toBeUndefined();
    expect(hashMetaEmail(' A@B.co ')).toBe(hash('a@b.co'));
  });

  it('writes Indian phone numbers in E.164 digits with 91', () => {
    for (const phone of ['9876543210', '+91 98765 43210', '919876543210', '09876543210', '+91-98765-43210', '0091 9876543210']) {
      expect(normalizeMetaPhone(phone)).toBe('919876543210');
    }
    expect(normalizeMetaPhone('+1 (650) 555-1212')).toBe('16505551212');
    expect(normalizeMetaPhone('12345')).toBeUndefined();
    expect(normalizeMetaPhone('911234567890')).toBeUndefined();
    expect(normalizeMetaPhone(undefined)).toBeUndefined();
  });

  it('splits names into lowercase first and last names without punctuation', () => {
    expect(splitMetaName('  Rahul  K. Sharma ')).toEqual({ fn: 'rahul', ln: 'sharma' });
    expect(splitMetaName("D'Souza")).toEqual({ fn: 'dsouza' });
    expect(splitMetaName('Valéry Dupont')).toEqual({ fn: 'valéry', ln: 'dupont' });
    expect(splitMetaName('Cruisin Member')).toEqual({});
    expect(splitMetaName('')).toEqual({});
  });

  it('normalises places, postcodes and country codes', () => {
    expect(normalizeMetaPlace('New Delhi')).toBe('newdelhi');
    expect(normalizeMetaPlace('Tamil Nadu')).toBe('tamilnadu');
    expect(normalizeMetaPlace(' -- ')).toBeUndefined();
    expect(normalizeMetaPostalCode(' 110 001 ', 'in')).toBe('110001');
    expect(normalizeMetaPostalCode('11000', 'in')).toBeUndefined();
    expect(normalizeMetaCountry('India')).toBe('in');
    expect(normalizeMetaCountry('IN')).toBe('in');
    expect(normalizeMetaCountry('Atlantis')).toBeUndefined();
  });

  it('hashes every known key, removes duplicates and leaves out unknown ones', () => {
    const keys = metaCustomerKeys({
      emails: ['Shopper@Example.com', undefined], emailHashes: [hash('shopper@example.com'), 'not-a-hash'],
      phones: ['+919876543210', '9876543210'], names: ['Asha Rao', 'Cruisin Member'],
      city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', country: 'India',
      externalIds: ['665f00000000000000000001', metaBrowserExternalId('ref')]
    });
    expect(keys).toEqual({
      em: [hash('shopper@example.com')], ph: [hash('919876543210')], fn: [hash('asha')], ln: [hash('rao')],
      ct: [hash('bengaluru')], st: [hash('karnataka')], zp: [hash('560001')], country: [hash('in')],
      external_id: [hash('665f00000000000000000001'), hash('browser:ref')]
    });
    expect(JSON.stringify(keys)).not.toMatch(/shopper|asha|9876543210|karnataka/i);
    expect(metaCustomerKeys({ emails: ['bad'], phones: [null] })).toEqual({});
  });
});
