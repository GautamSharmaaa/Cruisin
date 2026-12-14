import { describe, expect, it } from 'vitest';
import { visitorAddress } from './visitor-address';

const from = (values: Record<string, string>) => visitorAddress(new Headers(values));

describe('visitor address', () => {
  it('uses Cloudflare’s header when Cloudflare made the connection', () => {
    expect(from({ 'x-real-ip': '104.16.1.1', 'cf-connecting-ip': '106.195.50.123' })).toBe('106.195.50.123');
    expect(from({ 'x-real-ip': '2606:4700::1', 'cf-connecting-ip': '2401:4900::5' })).toBe('2401:4900::5');
  });

  it('ignores a claimed address from anyone else', () => {
    expect(from({ 'x-real-ip': '203.0.113.9', 'cf-connecting-ip': '1.2.3.4' })).toBe('203.0.113.9');
  });

  it('knows nothing without the hosting edge', () => {
    expect(from({ 'cf-connecting-ip': '1.2.3.4' })).toBeUndefined();
  });
});
