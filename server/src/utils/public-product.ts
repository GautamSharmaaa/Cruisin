// Governed by .rules v1.0
/** Product fields that may be sent to shoppers: cost, supplier and import data stay on the server. */
export const publicProductProjection = '-costPrice -costBreakdown -rawCatalogueAttributes -catalogueSource -lastCatalogueImportId -categoryMappingRaw -collectionMappingRaw';
