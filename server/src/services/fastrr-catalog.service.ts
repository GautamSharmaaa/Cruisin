import { randomInt } from 'node:crypto';
import { CollectionModel } from '../models/collection.model.js';
import { FastrrCatalogIdModel } from '../models/fastrr-catalog-id.model.js';
import { ProductModel } from '../models/product.model.js';
import { resolvePublicMedia } from './media/reference-resolver.service.js';
import { productCollectionMembership, publicProductQuery } from './product.service.js';
import { PRODUCT_GST_RATE } from './tax-rules.js';

type CatalogKind = 'product' | 'variant' | 'collection';
type CatalogKey = `${CatalogKind}:${string}`;
interface CatalogPage { page: number; limit: number }

const key = (kind: CatalogKind, id: unknown): CatalogKey => `${kind}:${String(id)}`;
const visibleCollection = { isVisible: true, isPublished: { $ne: false } } as const;
const htmlText = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

async function catalogIds(keys: CatalogKey[]): Promise<(catalogKey: CatalogKey) => number> {
  const ids = new Map<string, number>();
  let pending = [...new Set(keys)];
  for (let attempt = 0; pending.length && attempt <= 5; attempt++) {
    const rows = await FastrrCatalogIdModel.find({ _id: { $in: pending } }).lean();
    for (const row of rows) ids.set(row._id, row.externalId);
    pending = pending.filter(catalogKey => !ids.has(catalogKey));
    if (!pending.length || attempt === 5) break;

    try {
      await FastrrCatalogIdModel.bulkWrite(pending.map(catalogKey => ({
        updateOne: {
          filter: { _id: catalogKey },
          update: { $setOnInsert: { externalId: randomInt(1, 2 ** 48 - 1) } },
          upsert: true
        }
      })), { ordered: false });
    } catch (error) {
      // Another request may have inserted a mapping, or a random ID may have
      // collided. Re-read the mappings before allocating any missing IDs.
      if (!(typeof error === 'object' && error && 'code' in error && error.code === 11000)) throw error;
    }
  }
  if (pending.length) throw new Error('Unable to allocate all Fastrr catalog IDs');
  return (catalogKey) => {
    const id = ids.get(catalogKey);
    if (id === undefined) throw new Error('Fastrr catalog ID is missing');
    return id;
  };
}

const image = (url?: string): { src: string } | undefined => {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? { src: url } : undefined;
  } catch {
    return undefined;
  }
};

export const FastrrCatalogService = {
  async checkoutVariantIds(variantIds: string[]): Promise<number[]> {
    const keys = variantIds.map(variantId => key('variant', variantId));
    const id = await catalogIds(keys);
    return keys.map(id);
  },

  async products({ page, limit }: CatalogPage, collectionId?: number) {
    const query: Record<string, unknown> = { ...publicProductQuery, isAnalyticsTestData: { $ne: true } };
    if (collectionId !== undefined) {
      const mapping = await FastrrCatalogIdModel.findOne({ externalId: collectionId }).lean();
      if (!mapping?._id.startsWith('collection:')) return { total: 0, products: [] };
      const collection = await CollectionModel.findOne({
        _id: mapping._id.slice('collection:'.length),
        ...visibleCollection,
        isAnalyticsTestData: { $ne: true }
      }).select('_id slug productIds').lean();
      if (!collection) return { total: 0, products: [] };
      Object.assign(query, productCollectionMembership(collection));
    }

    const [total, rawProducts] = await Promise.all([
      ProductModel.countDocuments(query),
      ProductModel.find(query)
        .select('title slug description brand productTypeRaw tags comparePrice weight images variants createdAt updatedAt')
        .sort({ _id: 1 }).skip((page - 1) * limit).limit(limit).lean()
    ]);
    const products = await resolvePublicMedia(rawProducts) as typeof rawProducts;
    const variantsFor = (product: typeof products[number]) => product.variants.filter(variant => variant.enabled !== false);
    const id = await catalogIds(products.flatMap(product => [
      key('product', product._id), ...variantsFor(product).map(variant => key('variant', variant._id))
    ]));

    return { total, products: products.map(product => {
      const variants = variantsFor(product);
      const mainImage = image(product.images[0]?.url);
      return {
        id: id(key('product', product._id)),
        title: product.title,
        body_html: htmlText(product.description),
        vendor: product.brand,
        product_type: product.productTypeRaw ?? '',
        created_at: product.createdAt,
        updated_at: product.updatedAt,
        handle: product.slug,
        tags: product.tags.join(', '),
        status: 'active',
        image: mainImage,
        options: [
          { name: 'Color', values: [...new Set(variants.map(variant => variant.color))] },
          { name: 'Size', values: [...new Set(variants.map(variant => variant.size))] }
        ],
        variants: variants.map(variant => {
          const price = variant.priceOverride ?? variant.price;
          const weight = variant.weight ?? product.weight ?? 0;
          return {
            id: id(key('variant', variant._id)),
            title: `${variant.color} / ${variant.size}`,
            sku: variant.sku,
            price: price.toFixed(2),
            compare_at_price: product.comparePrice && product.comparePrice > price ? product.comparePrice.toFixed(2) : null,
            quantity: variant.stock,
            created_at: product.createdAt,
            updated_at: product.updatedAt,
            taxable: PRODUCT_GST_RATE > 0,
            option_values: { Color: variant.color, Size: variant.size },
            grams: Math.round(weight * 1000),
            weight,
            weight_unit: 'kg',
            image: image(variant.images[0]?.url) ?? mainImage
          };
        })
      };
    }) };
  },

  async collections({ page, limit }: CatalogPage) {
    const query = { ...visibleCollection, isAnalyticsTestData: { $ne: true } };
    const [total, rows] = await Promise.all([
      CollectionModel.countDocuments(query),
      CollectionModel.find(query)
        .select('title slug description cardImage heroImage thumbnailImage createdAt updatedAt')
        .sort({ _id: 1 }).skip((page - 1) * limit).limit(limit).lean()
    ]);
    const collections = await resolvePublicMedia(rows) as typeof rows;
    const id = await catalogIds(collections.map(collection => key('collection', collection._id)));
    return { total, collections: collections.map(collection => ({
      id: id(key('collection', collection._id)),
      title: collection.title,
      handle: collection.slug,
      body_html: htmlText(collection.description ?? ''),
      image: image(collection.cardImage) ?? image(collection.heroImage) ?? image(collection.thumbnailImage),
      created_at: collection.createdAt,
      updated_at: collection.updatedAt
    })) };
  }
};
