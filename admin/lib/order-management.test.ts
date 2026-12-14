import { describe, expect, it } from 'vitest';
import { canCancel, canCancelOrArchive, isCollectedOrder, orderTransitions } from './order-management';

describe('order management payment and delivery state', () => {
  it('counts collected COD alongside prepaid payments', () => {
    expect(isCollectedOrder({ paymentStatus: 'paid', orderStatus: 'delivered' })).toBe(true);
    expect(isCollectedOrder({ paymentStatus: 'cod_collected', orderStatus: 'delivered' })).toBe(true);
  });
  it('does not count pending COD or cancelled orders as collected', () => {
    expect(isCollectedOrder({ paymentStatus: 'cod_pending', orderStatus: 'shipped' })).toBe(false);
    expect(isCollectedOrder({ paymentStatus: 'cod_collected', orderStatus: 'cancelled' })).toBe(false);
    expect(isCollectedOrder({ paymentStatus: 'paid', orderStatus: 'cancelled' })).toBe(false);
  });
  it('does not offer manual delivery confirmation for shipped orders', () => {
    expect(orderTransitions.shipped).toEqual([]);
  });
});

describe('cancel and archive', () => {
  it('cancels only orders that have not left', () => {
    expect(['pending', 'placed', 'confirmed', 'processing'].every(canCancel)).toBe(true);
    expect(['shipped', 'delivered', 'returned', 'cancelled'].some(canCancel)).toBe(false);
  });
  it('still archives an already cancelled order, and leaves shipped or archived ones alone', () => {
    expect(canCancelOrArchive({ orderStatus: 'cancelled' })).toBe(true);
    expect(canCancelOrArchive({ orderStatus: 'shipped' })).toBe(false);
    expect(canCancelOrArchive({ orderStatus: 'placed', archivedAt: '2026-12-14T00:00:00.000Z' })).toBe(false);
  });
});
