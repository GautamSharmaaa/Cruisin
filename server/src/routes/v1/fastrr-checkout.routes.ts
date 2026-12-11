import { timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { optionalSession, requireAuth } from '../../middleware/auth.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { fastrrOrderIdSchema } from '../../services/fastrr-checkout-client.js';
import { captureMetaCheckout } from '../../services/meta-attribution.js';
import { canStartFastrrCheckout, fastrrCheckoutOnly, fastrrTestDiscount, OrderService } from '../../services/order.service.js';
import { ApiError } from '../../utils/api-error.js';
import { ApiResponse } from '../../utils/api-response.js';
import { asyncHandler } from '../../utils/async-handler.js';
import { idParamSchema } from '../../validators/common.validator.js';
import { checkoutSchema } from '../../validators/order.validator.js';

export const fastrrCheckoutRouter = Router();
const hostedCheckoutSchema = checkoutSchema.pick({
  expectedCartVersion: true, couponCode: true, idempotencyKey: true, meta: true, metaEventId: true
}).strict();
fastrrCheckoutRouter.get('/config', optionalSession, (req, res) => {
  const userId = req.user?.userId ?? '';
  const enabled = !req.user?.assisted && canStartFastrrCheckout(userId);
  res.set('Cache-Control', 'private, no-store').json(new ApiResponse({
    enabled,
    only: !req.user?.assisted && fastrrCheckoutOnly(),
    // Fastrr collects the delivery address itself, so every checkout entry can skip Cruisin's address form.
    hosted: enabled && env.FASTRR_SHIPMENT_OWNER === 'fastrr',
    testDiscount: enabled && fastrrTestDiscount(userId)
  }, 'Checkout availability loaded'));
});
fastrrCheckoutRouter.post('/session', requireAuth, validate({ body: checkoutSchema }), asyncHandler(async (
  req: Request<Record<string, string>, unknown, z.infer<typeof checkoutSchema>>, res
) => {
  if (req.user?.assisted) throw new ApiError(403, 'Fastrr checkout is unavailable in assisted access');
  const { meta, ...input } = req.body;
  const result = await OrderService.startFastrr(req.user?.userId ?? '', {
    ...input, metaAttribution: await captureMetaCheckout(req, meta)
  });
  res.set('Cache-Control', 'private, no-store').json(new ApiResponse(result, 'Checkout status loaded'));
}));
fastrrCheckoutRouter.post('/hosted-session', requireAuth, validate({ body: hostedCheckoutSchema }), asyncHandler(async (
  req: Request<Record<string, string>, unknown, z.infer<typeof hostedCheckoutSchema>>, res
) => {
  if (req.user?.assisted) throw new ApiError(403, 'Fastrr checkout is unavailable in assisted access');
  const { meta, ...input } = req.body;
  const result = await OrderService.startFastrr(req.user?.userId ?? '', {
    ...input, metaAttribution: await captureMetaCheckout(req, meta)
  });
  res.set('Cache-Control', 'private, no-store').json(new ApiResponse(result, 'Checkout status loaded'));
}));
fastrrCheckoutRouter.get('/:id', requireAuth, validate({ params: idParamSchema }), asyncHandler(async (req, res) => {
  const result = await OrderService.fastrrOrderStatus(req.user?.userId ?? '', String(req.params.id));
  res.set('Cache-Control', 'private, no-store').json(new ApiResponse(result, 'Checkout status loaded'));
}));

export const fastrrWebhookRouter = Router();
fastrrWebhookRouter.post('/orders', asyncHandler(async (req, res) => {
  if (!env.FASTRR_API_KEY || !env.FASTRR_API_SECRET || !env.FASTRR_WEBHOOK_TOKEN) throw new ApiError(404, 'Not found');
  const expected = Buffer.from(env.FASTRR_WEBHOOK_TOKEN);
  const supplied = Buffer.from(req.get('x-fastrr-webhook-token') ?? '');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new ApiError(401, 'Webhook authentication failed');
  const event = z.object({ order_id: fastrrOrderIdSchema }).safeParse(req.body);
  if (!event.success) throw new ApiError(400, 'Invalid Fastrr order reference');
  // This endpoint only schedules a signed Order Details lookup for a known ID.
  // Amounts, customer details and payment status in the notification are ignored.
  await OrderService.queueFastrrVerification(event.data.order_id);
  res.json(new ApiResponse(null, 'Fastrr event acknowledged'));
}));
