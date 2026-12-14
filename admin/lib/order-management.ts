import type { OrderDto } from '@/types/dto.types';

export type OrderStatus = 'pending' | 'placed' | 'confirmed' | 'processing' | 'shipped' | 'delivered' | 'cancelled' | 'returned';

// Delivery is confirmed by Shiprocket, not an admin dropdown.
export const orderTransitions: Record<OrderStatus, OrderStatus[]> = {
  pending: ['confirmed', 'cancelled'], placed: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'], processing: ['shipped', 'cancelled'],
  shipped: [], delivered: ['returned'], cancelled: [], returned: [],
};

export function isCollectedOrder(order: Pick<OrderDto, 'paymentStatus' | 'orderStatus'>): boolean {
  return order.orderStatus !== 'cancelled' && ['paid', 'cod_collected'].includes(order.paymentStatus);
}

/** A parcel that is on its way, delivered or returned cannot be cancelled from the order list. */
export function canCancel(orderStatus: string): boolean {
  return orderTransitions[orderStatus as OrderStatus]?.includes('cancelled') ?? false;
}

/** Orders "Cancel & archive" may act on: still cancellable, or already cancelled and only needing to be archived. */
export function canCancelOrArchive(order: Pick<OrderDto, 'orderStatus' | 'archivedAt'>): boolean {
  return !order.archivedAt && (order.orderStatus === 'cancelled' || canCancel(order.orderStatus));
}
