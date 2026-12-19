import { Types } from 'mongoose';
import { ProductModel } from '../models/product.model.js';

const readId = (value: unknown): string => {
  if (value instanceof Types.ObjectId || typeof value === 'string') return value.toString();
  return value && typeof value === 'object' && '_id' in value ? String(value._id) : '';
};

type OrderImageItem = { product: unknown; variant?: unknown; sku?: string; image?: string };
const hasOrderImage = (item: OrderImageItem): boolean => Boolean(item.image?.trim() && item.image !== '/product.webp');

export async function withAdminOrderImages<T extends { items?: OrderImageItem[] }>(orders: T[]): Promise<T[]> {
  const missing = orders.flatMap(order => (order.items ?? []).filter(item => !hasOrderImage(item)));
  if (!missing.length) return orders;

  const productIds = [...new Set(missing.map(item => readId(item.product)).filter(id => Types.ObjectId.isValid(id)))];
  const products = await ProductModel.find({ _id: { $in: productIds } })
    .select('images variants._id variants.sku variants.color variants.images').lean();
  const byId = new Map(products.map(product => [readId(product._id), product]));
  return orders.map(order => ({
    ...order,
    items: order.items?.map(item => {
      if (hasOrderImage(item)) return item;
      const product = byId.get(readId(item.product));
      const variants = product?.variants ?? [];
      const variantId = readId(item.variant);
      const variant = (variantId ? variants.find(candidate => readId(candidate._id) === variantId) : undefined)
        ?? (item.sku ? variants.find(candidate => candidate.sku === item.sku) : undefined);
      const sharesProductImage = new Set(variants.map(candidate => candidate.color?.trim().toLowerCase())).size <= 1;
      const image = variant?.images?.[0]?.url || (sharesProductImage ? product?.images?.[0]?.url : undefined);
      return { ...item, image, imageSource: image ? 'catalogue' : undefined };
    })
  }));
}
