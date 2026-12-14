import { describe, expect, it } from 'vitest';
import { internalPath } from './internal-path';

describe('redirect after sign-in', () => {
  it('keeps pages on this site, with their query', () => {
    expect(internalPath('/checkout')).toBe('/checkout');
    expect(internalPath('/checkout/fastrr?order=abc123')).toBe('/checkout/fastrr?order=abc123');
  });

  it('refuses anything a browser would take elsewhere', () => {
    for (const value of ['//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/..//evil.example', 'https://evil.example', 'javascript:alert(1)', '', null, undefined]) {
      expect(internalPath(value), String(value)).toBeUndefined();
    }
  });
});
