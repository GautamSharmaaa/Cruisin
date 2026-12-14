import { describe, expect, it } from 'vitest';
import type { Product } from '@/types/product.types';
import { maxBagQuantity, stockBoundQuantity } from './cart-quantity';

describe('stock-bound cart quantity', () => {
  it('never lets the requested quantity exceed available stock', () => {
    expect(stockBoundQuantity(21, 20)).toBe(20);
    expect(stockBoundQuantity(100, 4)).toBe(4);
  });

  it('keeps a positive quantity for available products and returns zero when sold out', () => {
    expect(stockBoundQuantity(-2, 5)).toBe(1);
    expect(stockBoundQuantity(1, 0)).toBe(0);
  });

  it('holds a bag to five of one size even when more is in stock', () => {
    const product = (stock: number) => ({ variants: [{ id: 'v', stock }] }) as unknown as Product;
    expect(maxBagQuantity(product(30), 'v')).toBe(5);
    expect(maxBagQuantity(product(2), 'v')).toBe(2);
  });
});
