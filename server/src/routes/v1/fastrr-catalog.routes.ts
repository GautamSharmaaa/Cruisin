import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { validate } from '../../middleware/validate.middleware.js';
import { FastrrCatalogService } from '../../services/fastrr-catalog.service.js';
import { ApiError } from '../../utils/api-error.js';
import { asyncHandler } from '../../utils/async-handler.js';

const integer = (max: number) => z.preprocess(
  value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value,
  z.number().int().positive().max(max)
);
const pagination = z.object({
  page: integer(1_000_000).default(1),
  limit: integer(100).default(100)
});
const collectionProducts = pagination.extend({ collection_id: integer(Number.MAX_SAFE_INTEGER) });

export const fastrrCatalogRouter = Router();
fastrrCatalogRouter.use((_req, _res, next) => {
  if (!env.FASTRR_CATALOG_ENABLED) return next(new ApiError(404, 'Not found'));
  next();
});

// Shiprocket consumes the {data: {total, products|collections}} envelope.
fastrrCatalogRouter.get('/products', validate({ query: pagination }), asyncHandler(async (req, res) => {
  res.json({ data: await FastrrCatalogService.products(pagination.parse(req.query)) });
}));
fastrrCatalogRouter.get('/collections', validate({ query: pagination }), asyncHandler(async (req, res) => {
  res.json({ data: await FastrrCatalogService.collections(pagination.parse(req.query)) });
}));
fastrrCatalogRouter.get('/collection-products', validate({ query: collectionProducts }), asyncHandler(async (req, res) => {
  const { collection_id, ...page } = collectionProducts.parse(req.query);
  res.json({ data: await FastrrCatalogService.products(page, collection_id) });
}));
