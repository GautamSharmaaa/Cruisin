// Governed by .rules v1.0
import { LogisticsJobService } from './logistics/logistics-job.service.js';
import { processAdminAlerts } from './admin-alert.service.js';
import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';

export const startDurableJobProcessor = (pollMilliseconds = 1_000): (() => void) => {
  let running = false;
  let stopped = false;
  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      for (let count = 0; count < 10 && await LogisticsJobService.processNext(); count += 1) { /* drain bounded work */ }
    } catch (error) {
      logger.error('Durable background job processor tick failed', { error });
    } finally {
      running = false;
    }
  };
  let alertRunning = false;
  const alerts = setInterval(() => {
    if (stopped || alertRunning) return;
    alertRunning = true;
    void processAdminAlerts().catch(() => logger.error("Admin WhatsApp alert job failed")).finally(() => { alertRunning = false; });
  }, 15_000);
  alerts.unref();
  let fastrrRunning = false;
  const fastrr = env.FASTRR_API_KEY && env.FASTRR_API_SECRET ? setInterval(() => {
    if (stopped || fastrrRunning) return;
    fastrrRunning = true;
    void import('./order.service.js').then(async ({ OrderService }) => {
      for (let count = 0; !stopped && count < 4 && await OrderService.processFastrrCheckout(); count++) { /* drain due attempts */ }
    }).catch(() => logger.error('Fastrr order reconciliation failed')).finally(() => { fastrrRunning = false; });
  }, 10_000) : undefined;
  fastrr?.unref();
  let fastrrShipmentsRunning = false;
  const fastrrShipments = env.FASTRR_SHIPMENT_OWNER === 'fastrr' ? setInterval(() => {
    if (stopped || fastrrShipmentsRunning) return;
    fastrrShipmentsRunning = true;
    void import('./logistics/logistics.service.js').then(({ LogisticsService }) => LogisticsService.linkFastrrShipments())
      .catch(() => logger.error('Fastrr shipment linking failed')).finally(() => { fastrrShipmentsRunning = false; });
  }, 5 * 60_000) : undefined;
  fastrrShipments?.unref();
  let shipmentSyncRunning = false;
  const shipmentSync = env.SHIPROCKET_ENABLED ? setInterval(() => {
    if (stopped || shipmentSyncRunning) return;
    shipmentSyncRunning = true;
    void import('./logistics/logistics.service.js').then(({ LogisticsService }) => LogisticsService.syncDueShiprocketShipments())
      .catch(() => logger.error('Shiprocket status sync failed')).finally(() => { shipmentSyncRunning = false; });
  }, 5 * 60_000) : undefined;
  shipmentSync?.unref();
  const timer = setInterval(() => { void tick(); }, pollMilliseconds);
  timer.unref();
  void tick();
  return () => { stopped = true; clearInterval(timer); clearInterval(alerts); if (fastrr) clearInterval(fastrr); if (fastrrShipments) clearInterval(fastrrShipments); if (shipmentSync) clearInterval(shipmentSync); };
};
