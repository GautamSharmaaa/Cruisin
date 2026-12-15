// Governed by .rules v1.0
'use client';

import { Archive, Eye, PackageCheck, RotateCcw, Search, Trash2, Truck, X } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { AdminCard, AdminDataTable, AdminDisclosure, AdminFilters, AdminStat, AdminStatsGrid } from '@/components/dashboard/admin-ui';
import { DateRangeFilter, isInDateRange, type DateRange } from '@/components/dashboard/date-range-filter';
import { OrderItemImage } from '@/components/dashboard/order-item-image';
import { StatusPill } from '@/components/dashboard/status-pill';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SelectField } from '@/components/ui/select-field';
import { COPY } from '@/constants/copy';
import { ORDER_MANAGEMENT_COPY } from '@/constants/order-management';
import { getOrderDeleteEligibility, useOrderManagementAction, useUpdateOrderStatus } from '@/hooks/useAdminMutations';
import { formatPrice } from '@/lib/utils';
import { canCancel, canCancelOrArchive, isCollectedOrder, orderTransitions, type OrderStatus } from '@/lib/order-management';
import type { OrderDto } from '@/types/dto.types';

export interface OrderManagerProps {
  orders: OrderDto[];
  isLoading: boolean;
  view: 'active' | 'archived' | 'all' | 'unfinished';
  onViewChange: (view: 'active' | 'archived' | 'all' | 'unfinished') => void;
}

const orderId = (order: OrderDto): string => order.id ?? order._id ?? order.createdAt ?? COPY.common.none;
const orderLabel = (order: OrderDto): string => order.orderNumber ?? orderId(order);
const orderStatusValues: OrderStatus[] = ['pending', 'placed', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned'];
const statusOptionsFor = (current: OrderStatus) => [current, ...orderTransitions[current]].map((value) => ({ value, label: value === 'placed' ? 'Placed' : value === 'returned' ? 'Returned' : COPY.orders.statuses[value as keyof typeof COPY.orders.statuses] ?? value }));
const statuses = ['all', ...orderStatusValues] as const;
const paymentStatuses = ['all', 'pending', 'authorized', 'paid', 'failed', 'partially_paid', 'cod_pending', 'cod_collected', 'refunded', 'partially_refunded'] as const;
const paymentModes = ['all', 'online', 'cod', 'partial'] as const;

export function OrderManager({ orders, isLoading, view, onViewChange }: OrderManagerProps): ReactNode {
  const updateStatus = useUpdateOrderStatus();
  const management = useOrderManagementAction();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<(typeof statuses)[number]>('all');
  const [paymentFilter, setPaymentFilter] = useState<(typeof paymentStatuses)[number]>('all');
  const [paymentModeFilter, setPaymentModeFilter] = useState<(typeof paymentModes)[number]>('all');
  const [dateRange, setDateRange] = useState<DateRange>('all');
  const [statusesById, setStatusesById] = useState<Record<string, OrderStatus>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [tracking, setTracking] = useState<Record<string, string>>({});
  const [selectedOrder, setSelectedOrder] = useState<OrderDto | null>(null);
  const [deleteOrder, setDeleteOrder] = useState<OrderDto | null>(null);
  const [typedOrderNumber, setTypedOrderNumber] = useState('');
  const [deleteReason, setDeleteReason] = useState('Test order cleanup');
  const [managementError, setManagementError] = useState('');
  const [managementNotice, setManagementNotice] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkRunning, setBulkRunning] = useState(false);

  const archiveOrder = (order: OrderDto): void => {
    const id = orderId(order);
    if (!window.confirm('Archive this order?\n\nThe order will be hidden from the default active order list. Payment, shipment, tracking and financial history remain unchanged.')) return;
    setManagementError('');
    setManagementNotice('');
    management.mutate({ id, action: 'archive' }, { onSuccess: () => setManagementNotice(`${orderLabel(order)} archived. Select Archived or All to review or restore it.`), onError: (error) => setManagementError(error.message) });
  };
  const cancelAndArchive = async (targets: OrderDto[]): Promise<void> => {
    const open = targets.filter((order) => canCancel(order.orderStatus));
    const paid = open.filter((order) => (order.amountPaid ?? 0) > 0).length;
    const summary = targets.length === 1 ? orderLabel(targets[0]!) : `${targets.length} orders`;
    if (!window.confirm(`Cancel and archive ${summary}?\n\n${open.length} will be cancelled and their stock returned. Cancelling cannot be undone; archived orders can be restored.${paid ? `\n${paid} already paid: you will still need to refund the money.` : ''}`)) return;
    setBulkRunning(true);
    setManagementError('');
    setManagementNotice('');
    const failed: string[] = [];
    for (const order of targets) {
      const id = orderId(order);
      try {
        // Archive only what was really cancelled, so a refused cancellation stays in the active list.
        if (canCancel(order.orderStatus)) await updateStatus.mutateAsync({ id, status: 'cancelled', note: notes[id]?.trim() || 'Cancelled and archived by admin' });
        await management.mutateAsync({ id, action: 'archive' });
      } catch (error) {
        failed.push(`${orderLabel(order)}: ${error instanceof Error ? error.message : 'could not be cancelled'}`);
      }
    }
    setSelectedIds([]);
    setBulkRunning(false);
    const done = targets.length - failed.length;
    if (done) setManagementNotice(`${done} ${done === 1 ? 'order' : 'orders'} cancelled and archived.`);
    if (failed.length) setManagementError(failed.join(' · '));
  };
  const restoreOrder = (order: OrderDto): void => {
    setManagementError('');
    setManagementNotice('');
    management.mutate({ id: orderId(order), action: 'restore' }, { onSuccess: () => setManagementNotice(`${orderLabel(order)} restored to the active order list.`), onError: (error) => setManagementError(error.message) });
  };
  const inspectDelete = async (order: OrderDto): Promise<void> => {
    setManagementError('');
    try {
      const eligibility = await getOrderDeleteEligibility(orderId(order));
      if (!eligibility.eligible) {
        window.alert(`This order cannot be permanently deleted.\n\nReason:\n${eligibility.blockers.join('\n')}\n\nArchive this order instead.`);
        return;
      }
      setDeleteOrder(order);
      setTypedOrderNumber('');
    } catch (error) {
      setManagementError(error instanceof Error ? error.message : 'Delete eligibility could not be checked.');
    }
  };
  const permanentlyDelete = (): void => {
    if (!deleteOrder) return;
    management.mutate({ id: orderId(deleteOrder), action: 'delete', orderNumber: typedOrderNumber, reason: deleteReason }, {
      onSuccess: () => setDeleteOrder(null),
      onError: (error) => setManagementError(error.message)
    });
  };

  const filteredOrders = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return orders.filter((order) => {
      const haystack = [orderId(order), order.orderNumber, order.shippingAddress?.fullName, order.shippingAddress?.phone, order.shippingAddress?.city, order.items?.map((item) => item.title + ' ' + item.sku + ' ' + (item.color ?? '') + ' ' + (item.size ?? '')).join(' '), order.couponCode, order.trackingNumber, order.cancellation?.reason, order.cancellation?.details, order.cancellation?.refundStatus].join(' ').toLowerCase();
      return (!needle || haystack.includes(needle)) && (statusFilter === 'all' || order.orderStatus === statusFilter) && (paymentFilter === 'all' || order.paymentStatus === paymentFilter) && (paymentModeFilter === 'all' || order.paymentMode === paymentModeFilter) && isInDateRange(order.createdAt, dateRange);
    });
  }, [dateRange, orders, paymentFilter, paymentModeFilter, query, statusFilter]);

  // Only rows still on screen are acted on, so a filter change can never cancel a hidden order.
  const selectedOrders = filteredOrders.filter((order) => selectedIds.includes(orderId(order)) && canCancelOrArchive(order));

  const stats = useMemo(() => ({
    total: filteredOrders.length,
    paid: filteredOrders.filter(isCollectedOrder).length,
    pending: filteredOrders.filter((order) => ['pending', 'placed'].includes(order.orderStatus)).length,
    shipped: filteredOrders.filter((order) => ['shipped', 'delivered'].includes(order.orderStatus)).length,
    cancelled: filteredOrders.filter((order) => order.orderStatus === 'cancelled').length,
    refundAction: filteredOrders.filter((order) => ['required', 'failed'].includes(order.cancellation?.refundStatus ?? '')).length,
    revenue: filteredOrders.filter(isCollectedOrder).reduce((sum, order) => sum + order.total, 0)
  }), [filteredOrders]);

  const onUpdate = (order: OrderDto): void => {
    const id = orderId(order);
    const status = statusesById[id] ?? order.orderStatus;
    if (status === 'cancelled' && (notes[id]?.trim().length ?? 0) < 3) {
      window.alert('Add an admin note explaining why this order is being cancelled.');
      return;
    }
    if (status === 'cancelled' && !window.confirm(COPY.orders.confirmCancel)) return;
    updateStatus.mutate({ id, status, note: notes[id], trackingNumber: tracking[id] ?? order.trackingNumber });
  };

  return <section className="grid min-w-0 gap-6">
    <AdminStatsGrid className="xl:grid-cols-7">
      <AdminStat label="Orders" value={stats.total} />
      <AdminStat label={ORDER_MANAGEMENT_COPY.collectedOrders} value={stats.paid} tone="success" />
      <AdminStat label="Pending/Placed" value={stats.pending} tone="warning" />
      <AdminStat label="Shipped/Delivered" value={stats.shipped} />
      <AdminStat label="Cancelled" value={stats.cancelled} tone="danger" />
      <AdminStat label="Refund action" value={stats.refundAction} tone={stats.refundAction ? 'danger' : 'success'} />
      <AdminStat label={ORDER_MANAGEMENT_COPY.collectedRevenue} value={formatPrice(stats.revenue)} tone="gold" />
    </AdminStatsGrid>

    <div className="flex flex-wrap gap-2" role="group" aria-label="Order archive view">{(['active', 'archived', 'all', 'unfinished'] as const).map((option) => <Button key={option} variant={view === option ? 'primary' : 'secondary'} onClick={() => onViewChange(option)}>{option === 'unfinished' ? 'Unfinished checkouts' : option[0].toUpperCase() + option.slice(1)}</Button>)}</div>
    {view === 'unfinished' ? <p className="text-sm text-text-secondary">These shoppers opened checkout and did not place an order, so there is no name, phone or address. They are not orders; stock held for an open one is released when its checkout expires.</p> : null}
    <DateRangeFilter value={dateRange} onChange={setDateRange} label="Order date range" />
    {managementNotice ? <p role="status" className="border border-success/50 bg-success/10 p-4 text-sm text-success">{managementNotice}</p> : null}
    {managementError ? <p role="alert" className="border border-danger/50 bg-danger/10 p-4 text-sm text-danger">{managementError}</p> : null}
    <AdminFilters action={<Button variant="secondary" onClick={() => { setQuery(''); setStatusFilter('all'); setPaymentFilter('all'); setPaymentModeFilter('all'); setDateRange('all'); }}>Reset Filters</Button>}>
      <label className="grid min-w-[260px] flex-1 gap-2 text-[11px] uppercase tracking-[0.14em] text-text-muted"><span>Search order, customer, product, cancellation</span><span className="flex h-11 items-center border border-border bg-background-input px-3"><Search size={16} className="mr-2 text-text-muted" /><input value={query} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-sm normal-case text-text-primary outline-none" /></span></label>
      <SelectField label="Order status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as (typeof statuses)[number])} options={statuses.map((value) => ({ value, label: value === 'all' ? 'All statuses' : value === 'placed' ? 'Placed' : value === 'returned' ? 'Returned' : COPY.orders.statuses[value] }))} />
      <SelectField label="Payment status" value={paymentFilter} onChange={(event) => setPaymentFilter(event.target.value as (typeof paymentStatuses)[number])} options={paymentStatuses.map((value) => ({ value, label: value === 'all' ? 'All payments' : value.replaceAll('_', ' ') }))} />
      <SelectField label="Payment mode" value={paymentModeFilter} onChange={(event) => setPaymentModeFilter(event.target.value as (typeof paymentModes)[number])} options={paymentModes.map((value) => ({ value, label: value === 'all' ? 'All methods' : value }))} />
    </AdminFilters>

    {selectedOrders.length ? <div className="flex flex-wrap items-center gap-3 border border-border bg-background-elevated p-4" role="region" aria-label="Selected orders">
      <p className="text-sm text-text-primary">{selectedOrders.length} selected</p>
      <Button variant="danger" onClick={() => void cancelAndArchive(selectedOrders)} disabled={bulkRunning}><Archive size={15} className="mr-2" />{bulkRunning ? 'Working…' : 'Cancel & archive selected'}</Button>
      <Button variant="secondary" onClick={() => setSelectedIds([])} disabled={bulkRunning}>Clear</Button>
    </div> : null}
    <AdminDataTable minWidth={990}>
      <thead className="text-xs uppercase tracking-[0.12em] text-text-secondary"><tr><th className="border-b border-border p-4">Order</th><th className="border-b border-border p-4">Customer</th><th className="border-b border-border p-4">Items</th><th className="border-b border-border p-4">Payment</th><th className="border-b border-border p-4">Fulfilment</th><th className="border-b border-border p-4">Value</th><th className="border-b border-border p-4">Actions</th></tr></thead>
      <tbody>{isLoading ? <tr><td className="p-4 text-text-secondary" colSpan={7}>{COPY.common.loading}</td></tr> : filteredOrders.map((order) => {
        const id = orderId(order);
        const status = statusesById[id] ?? order.orderStatus;
        const itemCount = order.items?.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
        return <tr key={id} className="border-b border-border-subtle align-top transition hover:bg-background-overlay/60">
          <td className="p-4">{canCancelOrArchive(order) ? <input type="checkbox" aria-label={'Select order ' + orderLabel(order)} className="mb-2 block h-4 w-4 accent-accent-gold" checked={selectedIds.includes(id)} disabled={bulkRunning} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...current, id] : current.filter((value) => value !== id))} /> : null}{order.archivedAt ? <span className="mb-2 inline-flex border border-warning/60 px-2 py-1 text-[10px] uppercase tracking-[0.12em] text-warning">Archived</span> : null}<Link className="block break-all font-mono text-text-primary hover:text-accent-gold" href={'/orders/' + id}>{orderLabel(order)}</Link><p className="mt-2 text-xs text-text-muted">{order.createdAt ? new Date(order.createdAt).toLocaleString('en-IN') : 'No date'}</p></td>
          <td className="p-4 text-text-secondary"><p className="text-text-primary">{order.shippingAddress?.fullName ?? 'Guest'}</p><p className="mt-1 text-xs">{order.shippingAddress?.phone ?? 'No phone'}</p><p className="mt-1 text-xs">{[order.shippingAddress?.city, order.shippingAddress?.state].filter(Boolean).join(', ')}</p></td>
          <td className="p-4 text-text-secondary"><p className="text-text-primary">{itemCount} items</p><p className="mt-1 max-w-72 truncate text-xs">{order.items?.map((item) => item.title + ' x' + item.quantity).join(', ') || 'No items'}</p>{order.items?.length ? <div className="mt-2 flex flex-wrap gap-1">{order.items.map((item, index) => <OrderItemImage key={index} image={item.image} title={[item.title, item.color].filter(Boolean).join(' · ')} catalogue={item.imageSource === 'catalogue'} />)}</div> : null}{order.couponCode ? <p className="mt-1 font-mono text-xs text-accent-gold">{order.couponCode}</p> : null}</td>
          <td className="p-4"><StatusPill tone={isCollectedOrder(order) ? 'success' : order.paymentStatus === 'failed' ? 'danger' : 'warning'}>{order.paymentStatus.replaceAll('_', ' ')}</StatusPill><p className="mt-2 text-xs text-text-muted">{order.paymentMode ?? order.paymentMethod ?? 'payment'} · paid {formatPrice(order.amountPaid ?? 0)} · due {formatPrice(order.orderStatus === 'cancelled' ? 0 : order.amountDue ?? order.total)}</p><p className="mt-1 max-w-48 truncate font-mono text-[10px] text-text-muted">{order.razorpayPaymentId ?? ''}</p></td>
          <td className="p-4"><StatusPill tone={order.orderStatus === 'cancelled' ? 'danger' : order.orderStatus === 'delivered' ? 'success' : 'warning'}>{order.orderStatus}</StatusPill><p className="mt-2 text-xs text-text-muted">{order.trackingNumber ?? 'No tracking'}</p>{order.cancellation ? <div className="mt-3 max-w-52 border-l-2 border-danger pl-2 text-xs"><p className="text-text-primary">{order.cancellation.reason}</p>{order.cancellation.details ? <p className="mt-1 line-clamp-2 text-text-muted">{order.cancellation.details}</p> : null}<p className="mt-1 uppercase tracking-[0.08em] text-danger">Refund {order.cancellation.refundStatus.replaceAll('_', ' ')}</p></div> : null}</td>
          <td className="p-4 font-mono text-accent-gold">{formatPrice(order.total)}<p className="mt-1 text-xs text-text-muted">Discount {formatPrice(order.discount ?? 0)}</p></td>
          <td className="min-w-48 p-4"><AdminDisclosure label="Order actions" accessibleLabel={`Order actions for ${orderLabel(order)}`}><div className="grid min-w-52 gap-2"><SelectField label={'Status for order ' + id} options={statusOptionsFor(order.orderStatus as OrderStatus)} value={status} onChange={(event) => setStatusesById((current) => ({ ...current, [id]: event.target.value as OrderStatus }))} /><Input label={'Tracking for order ' + id} value={tracking[id] ?? order.trackingNumber ?? ''} onChange={(event) => setTracking((current) => ({ ...current, [id]: event.target.value }))} /><Input label={'Admin note for order ' + id} value={notes[id] ?? ''} onChange={(event) => setNotes((current) => ({ ...current, [id]: event.target.value }))} /></div><div className="grid gap-2"><Button aria-label={'Update order ' + id} onClick={() => onUpdate(order)} disabled={updateStatus.isPending}><PackageCheck size={15} className="mr-2" />Update</Button><Link aria-label={'View order ' + id} href={'/orders/' + id} className="inline-flex h-11 items-center justify-center border border-border px-6 text-xs font-medium uppercase tracking-[0.08em] text-text-primary transition hover:border-border-strong"><Eye size={15} className="mr-2" />View</Link>{order.archivedAt ? <Button aria-label={'Restore order ' + id} variant="secondary" onClick={() => restoreOrder(order)} disabled={management.isPending}><RotateCcw size={15} className="mr-2" />Restore</Button> : <Button aria-label={'Archive order ' + id} variant="secondary" onClick={() => archiveOrder(order)} disabled={management.isPending}><Archive size={15} className="mr-2" />Archive</Button>}{!order.archivedAt && canCancel(order.orderStatus) ? <Button aria-label={'Cancel and archive order ' + id} variant="danger" onClick={() => void cancelAndArchive([order])} disabled={bulkRunning}><Archive size={15} className="mr-2" />Cancel &amp; archive</Button> : null}<Button aria-label={'Delete order ' + id} variant="danger" onClick={() => void inspectDelete(order)} disabled={management.isPending}><Trash2 size={15} className="mr-2" />Delete</Button><Button aria-label={'Details for order ' + id} variant="secondary" onClick={() => setSelectedOrder(order)}><Eye size={15} className="mr-2" />Quick details</Button></div></AdminDisclosure></td>
        </tr>;
      })}{!isLoading && filteredOrders.length === 0 ? <tr><td colSpan={7} className="p-8 text-center text-text-muted">{orders.length === 0 ? COPY.orders.empty : 'No orders match these filters.'}</td></tr> : null}</tbody>
    </AdminDataTable>

    {selectedOrder ? <OrderDrawer order={selectedOrder} onClose={() => setSelectedOrder(null)} /> : null}
    {deleteOrder ? <div className="fixed inset-0 z-50 grid place-items-center bg-background-primary/80 p-4" role="dialog" aria-modal="true" aria-labelledby="delete-order-title"><div className="w-full max-w-lg border border-danger/60 bg-background-elevated p-6 shadow-lg"><h2 id="delete-order-title" className="font-display text-2xl">Permanently delete {orderLabel(deleteOrder)}?</h2><p className="mt-3 text-sm leading-6 text-text-secondary">This is available only for an explicitly marked safe test order. Type the order number to confirm.</p><div className="mt-5 grid gap-4"><Input label="Order number" value={typedOrderNumber} onChange={(event) => setTypedOrderNumber(event.target.value)} /><Input label="Deletion reason" value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} /></div><div className="mt-6 flex flex-wrap justify-end gap-3"><Button variant="secondary" onClick={() => setDeleteOrder(null)}>Cancel</Button><Button variant="danger" onClick={permanentlyDelete} disabled={management.isPending || typedOrderNumber !== orderLabel(deleteOrder) || deleteReason.trim().length < 3}>Delete Permanently</Button></div></div></div> : null}
  </section>;
}

function OrderDrawer({ order, onClose }: { order: OrderDto; onClose: () => void }): ReactNode {
  return <div className="fixed inset-0 z-50 bg-background-primary/70 backdrop-blur" role="dialog" aria-modal="true">
    <div className="ml-auto grid h-full w-full max-w-3xl grid-rows-[auto_1fr] border-l border-border bg-background-primary shadow-lg">
      <div className="flex items-start justify-between gap-4 border-b border-border p-5"><div><p className="font-mono text-[11px] uppercase tracking-[0.16em] text-accent-gold">Order Detail</p><h2 className="mt-2 break-all font-display text-2xl text-text-primary">{orderLabel(order)}</h2></div><button type="button" aria-label="Close order detail" onClick={onClose} className="grid h-10 w-10 place-items-center border border-border text-text-secondary transition hover:border-accent-gold hover:text-accent-gold"><X size={16} /></button></div>
      <div className="min-h-0 overflow-auto p-5">
        <div className="grid gap-4 md:grid-cols-2">
          <AdminCard compact><h3 className="text-text-primary">Customer</h3><p className="mt-3 text-sm text-text-secondary">{order.shippingAddress?.fullName}</p><p className="text-sm text-text-secondary">{order.shippingAddress?.phone}</p><p className="mt-2 text-sm text-text-secondary">{[order.shippingAddress?.line1, order.shippingAddress?.line2, order.shippingAddress?.city, order.shippingAddress?.state, order.shippingAddress?.postalCode].filter(Boolean).join(', ')}</p></AdminCard>
          <AdminCard compact><h3 className="text-text-primary">Payment</h3><p className="mt-3 text-sm text-text-secondary">{order.paymentMethod} · {order.paymentStatus}</p><p className="mt-2 font-mono text-accent-gold">{formatPrice(order.total)}</p><p className="mt-1 text-xs text-text-muted">Subtotal {formatPrice(order.subtotal ?? 0)} · Tax {formatPrice(order.tax ?? 0)} · Shipping {formatPrice(order.shipping ?? 0)}</p></AdminCard>
        </div>
        {order.cancellation ? <AdminCard className="mt-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs uppercase tracking-[0.14em] text-danger">Cancellation request</p><h3 className="mt-2 text-text-primary">{order.cancellation.reason}</h3></div><StatusPill tone={['required', 'failed'].includes(order.cancellation.refundStatus) ? 'danger' : order.cancellation.refundStatus === 'refunded' || order.cancellation.refundStatus === 'not_required' ? 'success' : 'warning'}>Refund {order.cancellation.refundStatus.replaceAll('_', ' ')}</StatusPill></div>{order.cancellation.details ? <p className="mt-3 text-sm leading-6 text-text-secondary">{order.cancellation.details}</p> : null}<p className="mt-3 text-xs text-text-muted">Requested by {order.cancellation.requestedBy} · {new Date(order.cancellation.cancelledAt).toLocaleString('en-IN')}</p><Link href={'/orders/' + orderId(order)} className="mt-4 inline-flex h-10 items-center border border-border px-4 text-xs uppercase tracking-[0.1em] text-text-primary transition hover:border-accent-gold">Review & refund</Link></AdminCard> : null}
        <AdminCard className="mt-4"><h3 className="text-text-primary">Items</h3><div className="mt-4 grid gap-3">{order.items?.map((item) => <div key={item.sku + item.title} className="grid gap-3 border border-border bg-background-elevated p-3 sm:grid-cols-[56px_1fr_auto]"><OrderItemImage image={item.image} title={[item.title, item.color].filter(Boolean).join(' · ')} catalogue={item.imageSource === 'catalogue'} /><div><p className="text-sm text-text-primary">{item.title}</p><p className="mt-1 text-xs text-text-secondary">{[item.color, item.size].filter(Boolean).join(' / ') || 'Legacy order'}</p><p className="font-mono text-xs text-text-muted">{item.sku}</p></div><p className="font-mono text-sm text-accent-gold">{item.quantity} x {formatPrice(item.price)}</p></div>)}</div></AdminCard>
        <AdminCard className="mt-4"><h3 className="flex items-center gap-2 text-text-primary"><Truck size={16} />Timeline</h3><div className="mt-4 grid gap-3">{(order.timeline ?? []).map((event, index) => <div key={index} className="border-l border-accent-gold pl-4"><p className="text-sm text-text-primary">{event.status}</p><p className="text-xs text-text-muted">{new Date(event.timestamp).toLocaleString('en-IN')}</p>{event.note ? <p className="mt-1 text-sm text-text-secondary">{event.note}</p> : null}</div>)}</div></AdminCard>
      </div>
    </div>
  </div>;
}
