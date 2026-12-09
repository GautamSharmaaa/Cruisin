import express from 'express';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CollectionModel } from '../../models/collection.model.js';
import { FastrrCatalogIdModel } from '../../models/fastrr-catalog-id.model.js';
import { ProductModel } from '../../models/product.model.js';

const { settings } = vi.hoisted(() => ({ settings: { FASTRR_CATALOG_ENABLED: true } }));
vi.mock('../../config/env.js', () => ({ env: settings }));

const runId = new Types.ObjectId().toString();
const collectionId = new Types.ObjectId();
const productId = new Types.ObjectId();
const variantId = new Types.ObjectId();
const fixtures = ['published', 'draft', 'archived', 'test'].map(kind => ({
  _id: kind === 'published' ? productId : new Types.ObjectId(),
  title: `Fastrr fixture ${kind}`,
  slug: `${runId}-${kind}`,
  category: new Types.ObjectId(),
  description: 'Description <>&',
  richDescription: 'Description',
  basePrice: 899,
  costPrice: 312,
  status: kind === 'draft' ? 'draft' : 'published',
  isArchived: kind === 'archived',
  isAnalyticsTestData: kind === 'test',
  collectionSlugs: [runId],
  images: [{ url: 'https://cruisin.example/photos/product.webp', alt: 'Product', width: 200, height: 300 }],
  variants: [
    { _id: kind === 'published' ? variantId : new Types.ObjectId(), sku: `${runId}-${kind}-M`, size: 'M', color: 'Black', colorHex: '#000000', price: 899, priceOverride: 849, stock: 2 },
    { sku: `${runId}-${kind}-L`, size: 'L', color: 'Black', colorHex: '#000000', price: 899, stock: 3, enabled: false }
  ]
}));
const app = express();

beforeAll(async () => {
  const [{ fastrrCatalogRouter }, { errorHandler }] = await Promise.all([
    import('./fastrr-catalog.routes.js'),
    import('../../middleware/error.middleware.js')
  ]);
  app.use('/catalog', fastrrCatalogRouter);
  app.use(errorHandler);
  await mongoose.connect(process.env.MONGODB_URI!);
  await FastrrCatalogIdModel.createIndexes();
  await CollectionModel.create({ _id: collectionId, title: 'Fastrr test collection', slug: runId });
  await ProductModel.insertMany(fixtures);
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 1) return;
  await Promise.all([
    ProductModel.deleteMany({ _id: { $in: fixtures.map(fixture => fixture._id) } }),
    CollectionModel.deleteOne({ _id: collectionId }),
    FastrrCatalogIdModel.deleteMany({ _id: { $in: [`collection:${collectionId}`, `product:${productId}`, `variant:${variantId}`] } })
  ]);
  await mongoose.disconnect();
});

describe('Fastrr catalog API', () => {
  it('shares the same numeric IDs across feeds and concurrent first reads', async () => {
    const collections = await request(app).get('/catalog/collections').expect(200);
    const collection = collections.body.data.collections.find((item: { handle: string }) => item.handle === runId);
    expect(Number.isSafeInteger(collection.id)).toBe(true);

    const [all, inCollection] = await Promise.all([
      request(app).get('/catalog/products?page=1&limit=100').expect(200),
      request(app).get(`/catalog/collection-products?collection_id=${collection.id}&page=1&limit=12`).expect(200)
    ]);
    const product = all.body.data.products.find((item: { handle: string }) => item.handle === `${runId}-published`);
    expect(inCollection.body.data).toEqual({ total: 1, products: [product] });
    expect(all.body.data.products.filter((item: { handle: string }) => item.handle.startsWith(runId))).toHaveLength(1);
    expect(product).not.toHaveProperty('costPrice');
    expect(product.body_html).toBe('Description &lt;&gt;&amp;');
    expect(product.variants).toHaveLength(1);
    expect(product.variants[0]).toMatchObject({ price: '849.00', quantity: 2, image: product.image });
    expect([collection.id, product.id, product.variants[0].id].every(Number.isSafeInteger)).toBe(true);
    expect(new Set([collection.id, product.id, product.variants[0].id]).size).toBe(3);
    const next = await request(app).get(`/catalog/collection-products?collection_id=${collection.id}&page=2&limit=1`).expect(200);
    expect(next.body.data).toEqual({ total: 1, products: [] });
  });

  it('rejects repeated pagination parameters and fails closed when disabled', async () => {
    await request(app).get('/catalog/products?page=1&page=2').expect(400);
    await request(app).get('/catalog/collection-products?collection_id=9007199254740992').expect(400);
    settings.FASTRR_CATALOG_ENABLED = false;
    try {
      await request(app).get('/catalog/products').expect(404);
    } finally {
      settings.FASTRR_CATALOG_ENABLED = true;
    }
  });
});
