import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import sharp, { type OverlayOptions } from 'sharp';
import { env } from '../config/env.js';
import { OrderModel } from '../models/order.model.js';
import { resolvePublicMedia } from './media/reference-resolver.service.js';
import { withAdminOrderImages } from './order-images.service.js';

const audience = 'cruisin-whatsapp-order-photo';
const signingKey = createHmac('sha256', env.JWT_ACCESS_SECRET).update(audience).digest();
const maxImageBytes = 2 * 1024 * 1024;
const tileWidth = 192;
const photoHeight = 152;
const tileHeight = 184;

export const orderAlertImagePath = (id: string): string => {
  const token = jwt.sign({ sub: id }, signingKey, { algorithm: 'HS256', audience, expiresIn: '7d' });
  return `api/v1/whatsapp-order-images/${token}.jpg`;
};

export const orderAlertImageOrderId = (token: string): string | null => {
  if (!token || token.length > 512) return null;
  try {
    const claims = jwt.verify(token, signingKey, { algorithms: ['HS256'], audience });
    const id = typeof claims === 'object' ? claims.sub : undefined;
    return id && /^[a-f0-9]{24}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
};

async function thumbnail(source: string, signal: AbortSignal): Promise<Buffer | null> {
  if (signal.aborted) return null;
  try {
    const sourceUrl = new URL(source, env.CLIENT_URL);
    if (sourceUrl.protocol !== 'https:' || sourceUrl.username || sourceUrl.password) return null;
    // Use the same storefront image host allowlist and resizing as product pages.
    const optimizer = new URL('/_next/image', env.CLIENT_URL);
    optimizer.search = new URLSearchParams({ url: sourceUrl.href, w: '256', q: '75' }).toString();
    const res = await fetch(optimizer, { redirect: 'error', signal });
    const mime = res.headers.get('content-type') ?? '';
    if (!res.ok || !res.body || !/^image\/(?:jpe?g|png|webp|avif)(?:;|$)/i.test(mime)) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > maxImageBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return await sharp(Buffer.concat(chunks), { limitInputPixels: 5_000_000 })
      .rotate().resize(tileWidth - 8, photoHeight - 8, { fit: 'contain', background: '#f5f4f2' }).jpeg().toBuffer();
  } catch {
    return null;
  }
}

const escapeSvg = (value: string): string => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[char] ?? '');

async function loadPhotos(items: { sku: string; image?: string }[], photos: Map<string, Buffer | null>) {
  const resolved = await resolvePublicMedia(items) as typeof items;
  const sources = [...new Set(resolved.flatMap(item => item.image && !photos.has(item.image) ? [item.image] : []))];
  const signal = AbortSignal.timeout(3500);
  await Promise.all(Array.from({ length: Math.min(8, sources.length) }, async () => {
    while (sources.length && !signal.aborted) {
      const source = sources.pop();
      if (source) photos.set(source, await thumbnail(source, signal));
    }
  }));
  return new Map(resolved.map(item => [item.sku, item.image ? photos.get(item.image) : null]));
}

export async function renderOrderAlertImage(orderId: string): Promise<Buffer | null> {
  const order = await OrderModel.findById(orderId).select('items.product items.variant items.sku items.image').lean();
  if (!order?.items.length) return null;
  const [withImages] = await withAdminOrderImages([order]);
  const items = Array.from(new Map(withImages.items?.map(item => [item.sku, item])).values());
  const thumbs = new Map<string, Buffer | null>();
  const photos = await loadPhotos(items, thumbs);
  const unavailable = items.filter(item => !photos.get(item.sku));
  if (unavailable.length) {
    // Older orders can still point at retired media even when the variant has a current image.
    const missingImages = unavailable.map(({ product, variant, sku }) => ({ product, variant, sku, image: undefined }));
    const [fallback] = await withAdminOrderImages([{ items: missingImages }]);
    for (const [sku, photo] of await loadPhotos(fallback.items, thumbs)) {
      if (photo) photos.set(sku, photo);
    }
  }
  const columns = Math.min(6, Math.ceil(Math.sqrt(items.length)));
  const width = columns * tileWidth;
  const height = Math.ceil(items.length / columns) * tileHeight;
  const layers: OverlayOptions[] = [];
  const labels = items.map((item, index) => {
    const left = (index % columns) * tileWidth;
    const top = Math.floor(index / columns) * tileHeight;
    const photo = photos.get(item.sku);
    if (photo) layers.push({ input: photo, left: left + 4, top: top + 4 });
    const center = left + tileWidth / 2;
    const placeholder = photo ? '' : `<text x="${center}" y="${top + photoHeight / 2}">Photo unavailable</text>`;
    const sku = escapeSvg(item.sku);
    const fontSize = Math.min(14, 280 / Math.max(1, item.sku.length));
    return `${placeholder}<text x="${center}" y="${top + tileHeight - 12}" font-size="${fontSize}">${sku}</text>`;
  }).join('');
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="13" fill="#212121">${labels}</g></svg>`);
  return sharp({ create: { width, height, channels: 3, background: '#f5f4f2' } })
    .composite([...layers, { input: overlay }]).jpeg({ quality: 83 }).toBuffer();
}
