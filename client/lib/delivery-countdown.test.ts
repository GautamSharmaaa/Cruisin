import { describe, expect, it } from 'vitest';
import { deliveryCountdown } from './delivery-countdown';

describe('deliveryCountdown', () => {
  const now = new Date(2026, 11, 14, 23, 30);
  it('counts calendar days, not 24-hour blocks', () => {
    expect(deliveryCountdown(new Date(2026, 11, 18, 1, 0).toISOString(), now)).toBe('4 days to go');
    expect(deliveryCountdown(new Date(2026, 11, 15, 0, 5).toISOString(), now)).toBe('Arriving tomorrow');
    expect(deliveryCountdown(new Date(2026, 11, 14, 8, 0).toISOString(), now)).toBe('Arriving today');
    expect(deliveryCountdown(new Date(2026, 11, 7).toISOString(), now)).toBe('Running late');
  });
  it('says nothing without a usable date', () => {
    expect(deliveryCountdown(undefined, now)).toBeUndefined();
    expect(deliveryCountdown('soon', now)).toBeUndefined();
  });
});
