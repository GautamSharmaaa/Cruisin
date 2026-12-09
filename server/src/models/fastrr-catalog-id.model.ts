import { Schema, model } from 'mongoose';

const fastrrCatalogIdSchema = new Schema({
  _id: { type: String, required: true },
  externalId: { type: Number, required: true, unique: true }
}, { collection: 'fastrr_catalog_ids' });

export const FastrrCatalogIdModel = model('FastrrCatalogId', fastrrCatalogIdSchema);
