import {PhysicalUnitModel} from '../../models/physical-unit.model.js';
import {FulfillmentRecordModel} from '../../models/fulfillment-record.model.js';
// Governed by .rules v1.0
import crypto from 'node:crypto';
import type { HydratedDocument } from 'mongoose';
import { OrderModel } from '../../models/order.model.js';
import { ReturnRequestModel } from '../../models/return-request.model.js';
import type { ShipmentDocument } from '../../models/shipment.model.js';
import { ShipmentModel } from '../../models/shipment.model.js';
import type { ReconcileShipmentResult, ShipmentStatus, TrackingScan } from '../../types/logistics.types.js';
import { LogisticsProviderError } from '../../types/logistics.types.js';
import { logger } from '../../utils/logger.js';
import { InvoiceService } from '../invoice.service.js';
import { LogisticsNotificationService } from './logistics-notification.service.js';
import { canApplyShipmentStatus } from './logistics-status.js';
import { parseShiprocketDate } from './shiprocket-date.js';
import { confirmedShiprocketDeliveryDate } from './shiprocket-delivery.js';
import { planShiprocketTimestampRepair } from './shiprocket-timestamp-repair.js';

export type ShiprocketSyncSource = 'webhook' | 'manual_sync' | 'scheduled_reconciliation';

const safeDate = (value: string | Date | undefined): Date | undefined => {
  return parseShiprocketDate(value);
};

const scanFingerprint = (scan: TrackingScan): string => {
  const timestamp = safeDate(scan.timestamp)?.toISOString() ?? scan.timestamp;
  return crypto.createHash('sha256').update(`${timestamp}|${scan.rawStatus}|${scan.location ?? ''}|${scan.message}`).digest('hex');
};

const safeProviderError = (error: unknown): { code: string; message: string; retryable: boolean; correlationId?: string } => {
  const provider = error instanceof LogisticsProviderError ? error : undefined;
  return {
    code: provider?.code ?? 'unknown',
    message: (error instanceof Error ? error.message : 'Shiprocket synchronization failed')
      .replace(/(token|password|secret|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
      .slice(0, 500),
    retryable: provider?.retryable ?? false,
    correlationId: provider?.providerReference
  };
};

const notificationEventForStatus = (status: ShipmentStatus) => {
  if (['picked_up', 'shipped', 'in_transit', 'out_for_delivery', 'delivered', 'ndr'].includes(status)) return status as 'picked_up' | 'shipped' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'ndr';
  if (status === 'rto_initiated' || status === 'rto_in_transit') return 'rto_initiated' as const;
  if (status === 'rto_delivered') return 'rto_delivered' as const;
  return null;
};

const reconcileOrderFulfilment = async (orderId: unknown, status: ShipmentStatus, awb?: string): Promise<void> => {
  // The order carries the tracking number too, so admin and shopper screens agree with Shiprocket.
  const tracking = awb ? { trackingNumber: awb } : {};
  if (awb && ['awb_assigned', 'pickup_scheduled', 'out_for_pickup'].includes(status)) {
    await OrderModel.updateOne({ _id: orderId, trackingNumber: { $ne: awb } }, tracking);
    return;
  }
  if (status === 'delivered') {
    await OrderModel.updateOne(
      { _id: orderId, orderStatus: { $nin: ['cancelled', 'returned'] } },
      [{ $set: {
        ...tracking,
        fulfillmentStatus: 'fulfilled',
        orderStatus: 'delivered',
        paymentStatus: { $cond: [{ $and: [{ $or: [{ $eq: ['$paymentMode', 'cod'] }, { $eq: ['$paymentMethod', 'cod'] }] }, { $in: ['$paymentStatus', ['cod_pending', 'paid']] }] }, 'cod_collected', '$paymentStatus'] },
        amountPaid: { $cond: [{ $and: [{ $or: [{ $eq: ['$paymentMode', 'cod'] }, { $eq: ['$paymentMethod', 'cod'] }] }, { $in: ['$paymentStatus', ['cod_pending', 'paid']] }] }, '$total', '$amountPaid'] },
        amountDue: { $cond: [{ $and: [{ $or: [{ $eq: ['$paymentMode', 'cod'] }, { $eq: ['$paymentMethod', 'cod'] }] }, { $in: ['$paymentStatus', ['cod_pending', 'paid']] }] }, 0, '$amountDue'] }
      } }],
      { updatePipeline: true }
    );
    return;
  }
  if (['picked_up', 'shipped', 'in_transit', 'reached_destination_hub', 'out_for_delivery'].includes(status)) {
    await OrderModel.updateOne(
      { _id: orderId, orderStatus: { $in: ['pending', 'placed', 'confirmed', 'processing', 'shipped'] } },
      { $set: { fulfillmentStatus: 'partially_fulfilled', orderStatus: 'shipped', ...tracking } }
    );
    return;
  }
  if (status === 'rto_delivered') {
    await OrderModel.updateOne({ _id: orderId }, { $set: { fulfillmentStatus: 'returned' } });
    return;
  }
  if (status === 'lost' || status === 'damaged') {
    await OrderModel.updateOne({ _id: orderId }, { $set: { fulfillmentStatus: 'logistics_error' } });
  }
};

const assertIdentifierIntegrity = (current: string | null | undefined, incoming: string | undefined, label: string): void => {
  if (current && incoming && current !== incoming) {
    throw new LogisticsProviderError('invalid_payload', `Shiprocket returned a conflicting ${label}`, false, 409);
  }
};

type ReturnWorkflowStatus = 'reverse_pickup' | 'in_transit' | 'warehouse_received';

const returnWorkflowStatus = (status: ShipmentStatus): ReturnWorkflowStatus | undefined => {
  if (['delivered', 'returned'].includes(status)) return 'warehouse_received';
  if (['out_for_pickup', 'picked_up', 'shipped', 'in_transit', 'reached_destination_hub', 'out_for_delivery', 'return_in_transit'].includes(status)) return 'in_transit';
  if (['provider_order_created', 'awb_assigned', 'pickup_scheduled'].includes(status)) return 'reverse_pickup';
  return undefined;
};

const synchronizeReturnRequest = async (
  shipment: HydratedDocument<ShipmentDocument>,
  status: ShipmentStatus,
  source: ShiprocketSyncSource
): Promise<void> => {
  if (shipment.shipmentType !== 'return' || !shipment.sourceOrderId) return;
  const target = returnWorkflowStatus(status);
  const identity = {
    $or: [
      { reverseShipment: shipment._id },
      { requestNumber: shipment.sourceOrderId }
    ],
    $and: [{
      $or: [
        { reverseShipment: shipment._id },
        { reverseShipment: { $exists: false } },
        { reverseShipment: null }
      ]
    }]
  };
  if (!target) {
    await ReturnRequestModel.updateOne(identity, { $set: { reverseShipment: shipment._id } });
    return;
  }
  const allowedCurrentStatuses: Record<ReturnWorkflowStatus, Array<'approved' | ReturnWorkflowStatus>> = {
    reverse_pickup: ['approved'],
    in_transit: ['approved', 'reverse_pickup'],
    warehouse_received: ['approved', 'reverse_pickup', 'in_transit']
  };
  const now = new Date();
  const transition = await ReturnRequestModel.updateOne(
    { ...identity, status: { $in: allowedCurrentStatuses[target] } },
    {
      $set: {
        reverseShipment: shipment._id,
        status: target,
        ...(target === 'warehouse_received' ? { warehouseReceivedAt: shipment.deliveredDate ?? now } : {})
      },
      $push: {
        history: {
          action: `shiprocket_${target}`,
          note: `Return status synchronized from Shiprocket (${source})`,
          createdAt: now
        }
      }
    }
  );
  if (!transition.modifiedCount) {
    await ReturnRequestModel.updateOne(identity, { $set: { reverseShipment: shipment._id } });
  }
};

export const applyShiprocketSnapshot = async (
  shipment: HydratedDocument<ShipmentDocument>,
  snapshot: ReconcileShipmentResult,
  source: ShiprocketSyncSource
): Promise<{ shipment: HydratedDocument<ShipmentDocument>; changed: boolean; statusChanged: boolean; scansAdded: number }> => {
  const now = new Date();
  const previousStatus = shipment.shipmentStatus as ShipmentStatus;
  let changed = false;
  let scansAdded = 0;
  assertIdentifierIntegrity(shipment.providerOrderId, snapshot.providerOrderId, 'order ID');
  assertIdentifierIntegrity(shipment.providerShipmentId, snapshot.providerShipmentId, 'shipment ID');
  assertIdentifierIntegrity(shipment.awb, snapshot.awb, 'AWB');
  const assign = <T>(current: T, incoming: T | undefined, setter: (value: T) => void): void => {
    if (incoming === undefined || incoming === null || incoming === current) return;
    setter(incoming);
    changed = true;
  };
  assign(shipment.providerOrderId ?? undefined, snapshot.providerOrderId, (value) => { shipment.providerOrderId = value as string; });
  assign(shipment.providerShipmentId ?? undefined, snapshot.providerShipmentId, (value) => { shipment.providerShipmentId = value as string; });
  assign(shipment.awb ?? undefined, snapshot.awb, (value) => { shipment.awb = value as string; });
  assign(shipment.courierId ?? undefined, snapshot.courierId, (value) => { shipment.courierId = value as number; });
  assign(shipment.courierName ?? undefined, snapshot.courierName, (value) => { shipment.courierName = value as string; });
  assign(shipment.pickupStatus ?? undefined, snapshot.pickupStatus, (value) => { shipment.pickupStatus = value as string; });
  assign(shipment.providerStatusId ?? undefined, snapshot.providerStatusId, (value) => { shipment.providerStatusId = value as number; });
  assign(shipment.rawProviderStatus ?? undefined, snapshot.rawStatus, (value) => { shipment.rawProviderStatus = value as string; });
  assign(shipment.shippingMode ?? undefined, snapshot.shippingMode, (value) => { shipment.shippingMode = value as 'surface' | 'air' | 'unknown'; });
  assign(shipment.providerShippingCost ?? undefined, snapshot.providerShippingCost, (value) => { shipment.providerShippingCost = value as number; });
  assign(shipment.codCharge ?? undefined, snapshot.codCharge, (value) => { shipment.codCharge = value as number; });
  assign(shipment.otherProviderCharges ?? undefined, snapshot.otherProviderCharges, (value) => { shipment.otherProviderCharges = value as number; });
  assign(shipment.rtoCost ?? undefined, snapshot.rtoCost, (value) => { shipment.rtoCost = value as number; });
  assign(shipment.providerBilledFreightCost ?? undefined, snapshot.providerBilledFreightCost, (value) => { shipment.providerBilledFreightCost = value as number; });
  assign(shipment.providerBilledCodCharge ?? undefined, snapshot.providerBilledCodCharge, (value) => { shipment.providerBilledCodCharge = value as number; });
  assign(shipment.providerBilledOtherCharges ?? undefined, snapshot.providerBilledOtherCharges, (value) => { shipment.providerBilledOtherCharges = value as number; });
  assign(shipment.providerBilledRtoCost ?? undefined, snapshot.providerBilledRtoCost, (value) => { shipment.providerBilledRtoCost = value as number; });
  assign(shipment.providerBilledTotal ?? undefined, snapshot.providerBilledTotal, (value) => { shipment.providerBilledTotal = value as number; });
  assign(shipment.providerBillingStatus ?? undefined, snapshot.providerBillingStatus, (value) => { shipment.providerBillingStatus = value as 'unavailable' | 'current'; });
  assign(shipment.providerBillingSource ?? undefined, snapshot.providerBillingSource, (value) => { shipment.providerBillingSource = value as 'statement'; });
  if (snapshot.providerBillingStatus === 'current') shipment.providerBillingSyncedAt = now;
  if (shipment.package && snapshot.chargedWeightKg !== undefined && shipment.package.chargedWeightKg !== snapshot.chargedWeightKg) {
    shipment.package.chargedWeightKg = snapshot.chargedWeightKg;
    changed = true;
  }
  const pickupDate = safeDate(snapshot.pickupDate);
  if (pickupDate && shipment.pickupDate?.getTime() !== pickupDate.getTime()) {
    shipment.pickupDate = pickupDate;
    changed = true;
  }
  const estimatedDelivery = safeDate(snapshot.estimatedDelivery);
  if (estimatedDelivery && shipment.estimatedDelivery?.getTime() !== estimatedDelivery.getTime()) {
    shipment.estimatedDelivery = estimatedDelivery;
    changed = true;
  }
  // A courier or AWB booking can be dropped while the order stays open in Shiprocket, so only a cancelled
  // order ends a forward parcel. The order itself is cancelled by OrderService, which also returns the stock.
  const courierOnlyCancel = snapshot.status === 'cancelled' && !snapshot.orderCancelled
    && shipment.shipmentType !== 'return' && shipment.shipmentType !== 'exchange_replacement';
  if (!courierOnlyCancel && snapshot.status !== previousStatus && canApplyShipmentStatus(previousStatus, snapshot.status)) {
    shipment.shipmentStatus = snapshot.status;
    changed = true;
  }
  const timestampRepair = planShiprocketTimestampRepair({
    deliveredDate: shipment.deliveredDate ?? undefined,
    lastTrackingUpdate: shipment.lastTrackingUpdate ?? undefined,
    trackingScans: shipment.trackingScans.map((scan) => ({
      fingerprint: scan.fingerprint, status: scan.status as ShipmentStatus,
      rawStatus: scan.rawStatus, message: scan.message, timestamp: scan.timestamp,
      location: scan.location ?? undefined, providerStatusId: scan.providerStatusId ?? undefined
    }))
  }, snapshot, now.getTime());
  if (timestampRepair?.scansCorrected) {
    shipment.set('trackingScans', timestampRepair.trackingScans);
    changed = true;
  }
  const existing = new Set(shipment.trackingScans.map((scan) => scan.fingerprint));
  for (const scan of snapshot.scans) {
    const timestamp = safeDate(scan.timestamp);
    if (!timestamp) continue;
    const fingerprint = scanFingerprint(scan);
    if (existing.has(fingerprint)) continue;
    shipment.trackingScans.push({ ...scan, fingerprint, timestamp });
    existing.add(fingerprint);
    scansAdded += 1;
    changed = true;
  }
  shipment.trackingScans.sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime());
  if (shipment.trackingScans.length > 200) shipment.trackingScans.splice(0, shipment.trackingScans.length - 200);
  const latestTracking = shipment.trackingScans.at(-1)?.timestamp;
  if (latestTracking) shipment.lastTrackingUpdate = latestTracking;
  const currentStatus = shipment.shipmentStatus as ShipmentStatus;
  const statusChanged = previousStatus !== currentStatus;
  const deliveredDate = confirmedShiprocketDeliveryDate(snapshot, now.getTime());
  const previousDeliveryTime = shipment.deliveredDate?.getTime();
  if (currentStatus === 'delivered' && deliveredDate && (previousDeliveryTime === undefined
    || !Number.isFinite(previousDeliveryTime) || previousDeliveryTime > now.getTime()
    || deliveredDate.getTime() < previousDeliveryTime)) {
    shipment.deliveredDate = deliveredDate;
    changed = true;
  }
  if (statusChanged && currentStatus === 'ndr' && shipment.ndr) {
    shipment.ndr.occurredAt ??= latestTracking ?? now;
    shipment.ndr.reason = snapshot.scans.at(-1)?.message ?? 'Delivery attempt failed';
    shipment.ndr.attemptCount += 1;
  }
  if (currentStatus.startsWith('rto_') && shipment.rto) {
    shipment.rto.initiatedAt ??= latestTracking ?? now;
    shipment.rto.status = currentStatus === 'rto_delivered' ? 'delivered' : currentStatus === 'rto_in_transit' ? 'in_transit' : 'initiated';
  }
  const targetReturnStatus = shipment.shipmentType === 'return' ? returnWorkflowStatus(currentStatus) : undefined;
  if (targetReturnStatus) {
    const nextReturnStatus = targetReturnStatus === 'warehouse_received' ? 'received' : targetReturnStatus;
    if (shipment.returnStatus !== nextReturnStatus) {
      shipment.returnStatus = nextReturnStatus;
      changed = true;
    }
  }
  shipment.lastSyncAttemptAt = now;
  shipment.lastSuccessfulSyncAt = now;
  shipment.lastSyncAt = now;
  shipment.lastSyncSource = source;
  shipment.syncErrorCode = undefined;
  shipment.lastProviderError = undefined;
  if (source === 'webhook') shipment.lastWebhookAt = now;
  await shipment.save();
  if(['shipped','in_transit','out_for_delivery','delivered'].includes(currentStatus)&&!(process.env.NODE_ENV==='test'&&PhysicalUnitModel.db.readyState!==1)){await PhysicalUnitModel.updateMany({shipment:shipment._id,state:{$in:['READY_FOR_HANDOVER','HANDED_OVER']}},{$set:{state:'SHIPPED'},$inc:{version:1},$push:{history:{action:'unit.carrier_confirmed',to:'SHIPPED',actor:'shiprocket',order:String(shipment.order),shipment:shipment.id,at:new Date()}}});await FulfillmentRecordModel.updateMany({shipment:shipment._id,stage:{$in:['READY_FOR_HANDOVER','HANDED_OVER']}},{$set:{stage:'SHIPPED'},$inc:{version:1}});}
  await synchronizeReturnRequest(shipment, currentStatus, source);
  const affectsForwardOrder = shipment.shipmentType !== 'return' && shipment.shipmentType !== 'exchange_replacement';
  // Always reconcile the parent order. This repairs legacy/stale order records even
  // when Shiprocket repeats the same terminal shipment status on a later sync.
  if (affectsForwardOrder) {
    await reconcileOrderFulfilment(shipment.order, currentStatus, shipment.awb ?? undefined);
    if (currentStatus === 'delivered') {
      try {
        await InvoiceService.ensureForOrder(String(shipment.order), shipment.deliveredDate ?? undefined);
      } catch (error) {
        logger.error('Delivered-order invoice could not be created from Shiprocket synchronization', { orderId: String(shipment.order), error });
      }
    }
  }
  const eventType = statusChanged ? notificationEventForStatus(currentStatus) : null;
  if (eventType) {
    await LogisticsNotificationService.emit({
      eventType,
      orderId: String(shipment.order),
      shipmentId: String(shipment._id),
      entityReference: shipment.rawProviderStatus ?? undefined,
      source: source === 'webhook' ? 'webhook' : source === 'scheduled_reconciliation' ? 'job' : 'service'
    });
  }
  return { shipment, changed, statusChanged, scansAdded };
};

export const recordShiprocketSyncFailure = async (shipmentId: string, source: ShiprocketSyncSource, error: unknown): Promise<void> => {
  const safe = safeProviderError(error);
  const now = new Date();
  await ShipmentModel.updateOne({ _id: shipmentId }, {
    $set: {
      lastSyncAttemptAt: now,
      lastSyncSource: source,
      syncErrorCode: safe.code,
      lastProviderError: { ...safe, occurredAt: now }
    }
  });
};
