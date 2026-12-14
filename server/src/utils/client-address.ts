// Governed by .rules v1.0
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export const sameSecret = (given: string, expected: string): boolean => {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
};

const ipv6Network = (address: string): string => {
  const [left = '', right] = (address.split('%')[0] ?? '').split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const gap = right === undefined ? 0 : Math.max(0, 8 - head.length - tail.length);
  return [...head, ...Array<string>(gap).fill('0'), ...tail].slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(':');
};

/** The key one visitor's limits are counted under. A single IPv6 customer holds a whole /64 network. */
export const visitorKey = (ip: string | undefined): string => {
  const address = (ip ?? '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIP(address) === 6) return ipv6Network(address) + '::/64';
  return address || 'unknown';
};
