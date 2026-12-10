import type { ReactNode } from 'react';
import { FastrrCheckoutStatus } from '@/components/checkout/fastrr-checkout-status';

interface FastrrPageProps { searchParams: Promise<{ order?: string }> }

export default async function FastrrStatusPage({ searchParams }: FastrrPageProps): Promise<ReactNode> {
  const { order } = await searchParams;
  const orderId = typeof order === 'string' && /^[a-f0-9]{24}$/.test(order) ? order : undefined;
  return <FastrrCheckoutStatus orderId={orderId} />;
}
