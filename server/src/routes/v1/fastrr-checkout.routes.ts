import { timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { refreshCookieOptions, requestContext } from '../../controllers/auth.controller.js';
import { optionalSession, requireAuth } from '../../middleware/auth.middleware.js';
import { fastrrGuestCheckoutLimiter, fastrrGuestClaimLimiter } from '../../middleware/rate-limit.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { fastrrOrderIdSchema } from '../../services/fastrr-checkout-client.js';
import { captureMetaCheckout } from '../../services/meta-attribution.js';
import { AuthService } from '../../services/auth.service.js';
import { canStartFastrrCheckout, canStartFastrrGuestCheckout, fastrrCheckoutOnly, fastrrTestDiscount, OrderService } from '../../services/order.service.js';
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
    hosted: enabled,
    testDiscount: enabled && fastrrTestDiscount(userId),
    // Signed-out shoppers go straight into Fastrr and verify their phone there.
    guest: !req.user && canStartFastrrGuestCheckout()
  }, 'Checkout availability loaded'));
});

// The browser that started a signed-out checkout holds its one-time sign-in claim. Only the hash is stored.
const guestClaimCookie = 'fastrrCheckoutClaim';
const guestClaimCookieBase = {
  httpOnly: true, secure: env.NODE_ENV === 'production', sameSite: env.COOKIE_SAME_SITE,
  domain: env.COOKIE_DOMAIN, path: '/api/v1/fastrr/checkout'
};
const readGuestClaim = (req: Request): string | undefined => {
  const value: unknown = req.cookies?.[guestClaimCookie];
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
};
fastrrCheckoutRouter.post('/guest-session', fastrrGuestCheckoutLimiter, optionalSession, validate({ body: hostedCheckoutSchema }), asyncHandler(async (
  req: Request<Record<string, string>, unknown, z.infer<typeof hostedCheckoutSchema>>, res
) => {
  if (req.user) throw new ApiError(409, 'You are signed in. Refresh the page to continue to checkout.');
  if (!req.sessionId) throw new ApiError(400, 'A valid guest session is required');
  const { meta, ...input } = req.body;
  const { claim, ...result } = await OrderService.startFastrrGuest(req.sessionId, readGuestClaim(req), {
    ...input, metaAttribution: await captureMetaCheckout(req, meta)
  }, req.ip);
  if (claim) res.cookie(guestClaimCookie, claim, { ...guestClaimCookieBase, maxAge: 24 * 60 * 60 * 1000 });
  res.set('Cache-Control', 'private, no-store').json(new ApiResponse(result, 'Checkout status loaded'));
}));
fastrrCheckoutRouter.post('/guest/:id/claim', fastrrGuestClaimLimiter, validate({ params: idParamSchema }), asyncHandler(async (req, res) => {
  const claim = readGuestClaim(req);
  if (!claim) throw new ApiError(404, 'Checkout not found');
  const { customerId, ...status } = await OrderService.claimFastrrGuest(String(req.params.id), claim);
  const login = customerId ? await AuthService.fastrrCheckoutLogin(customerId, requestContext(req)) : null;
  res.set('Cache-Control', 'private, no-store');
  if (!login) {
    res.json(new ApiResponse({ ...status, signedIn: false }, 'Checkout status loaded'));
    return;
  }
  res.clearCookie(guestClaimCookie, guestClaimCookieBase)
    .cookie('refreshToken', login.tokens.refreshToken, refreshCookieOptions)
    .json(new ApiResponse({ ...status, signedIn: true, user: login.user, accessToken: login.tokens.accessToken }, 'Signed in after checkout'));
}));
fastrrCheckoutRouter.post('/session', requireAuth, validate({ body: checkoutSchema }), asyncHandler(async (
  req: Request<Record<string, string>, unknown, z.infer<typeof checkoutSchema>>, res
) => {
  if (req.user?.assisted) throw new ApiError(403, 'Checkout is unavailable in assisted access');
  const { meta, ...input } = req.body;
  const result = await OrderService.startFastrr(req.user?.userId ?? '', {
    ...input, metaAttribution: await captureMetaCheckout(req, meta)
  });
  res.set('Cache-Control', 'private, no-store').json(new ApiResponse(result, 'Checkout status loaded'));
}));
fastrrCheckoutRouter.post('/hosted-session', requireAuth, validate({ body: hostedCheckoutSchema }), asyncHandler(async (
  req: Request<Record<string, string>, unknown, z.infer<typeof hostedCheckoutSchema>>, res
) => {
  if (req.user?.assisted) throw new ApiError(403, 'Checkout is unavailable in assisted access');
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

fastrrCheckoutRouter.post('/:id/cancel', requireAuth, validate({ params: idParamSchema }), asyncHandler(async (req, res) => {
  const result = await OrderService.cancelFastrrCheckout({ userId: req.user?.userId ?? '' }, String(req.params.id));
  res.set('Cache-Control', 'private, no-store').json(new ApiResponse(result, 'Checkout status loaded'));
}));

fastrrCheckoutRouter.post('/guest/:id/cancel', fastrrGuestClaimLimiter, validate({ params: idParamSchema }), asyncHandler(async (req, res) => {
  const claim = readGuestClaim(req);
  if (!claim) throw new ApiError(404, 'Checkout not found');
  const result = await OrderService.cancelFastrrCheckout({ claim }, String(req.params.id));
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
