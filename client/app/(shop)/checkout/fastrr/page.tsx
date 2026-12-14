import type { ReactNode } from 'react';
import { FastrrCheckoutStatus } from '@/components/checkout/fastrr-checkout-status';

interface FastrrPageProps { searchParams: Promise<{ order?: string }> }

export default async function FastrrStatusPage({ searchParams }: FastrrPageProps): Promise<ReactNode> {
  const { order } = await searchParams;
  // Fastrr adds its own parameters to this address, sometimes straight after ours.
  const orderId = typeof order === 'string' ? /^[a-f0-9]{24}(?![a-f0-9])/.exec(order)?.[0] : undefined;
  return <FastrrCheckoutStatus orderId={orderId} />;
}
