import { z } from 'zod';
import type { Feature, FeatureCollection, Geometry } from 'geojson';

/** Supported high-level OSINT layer categories. */
export const layerCategorySchema = z.enum([
  'aviation',
  'maritime',
  'cameras',
  'space',
  'hazards',
  'infrastructure',
  'custom',
]);
export type LayerCategory = z.infer<typeof layerCategorySchema>;

/** Transport strategy used by a DataLayerProvider. */
export const transportModeSchema = z.enum(['poll', 'stream', 'static']);
export type TransportMode = z.infer<typeof transportModeSchema>;

/**
 * WGS84 bounding box `[west, south, east, north]`.
 * Supports antimeridian-crossing boxes where `west > east` (e.g., `[170, -10, -170, 10]`).
 */
export const boundingBoxSchema = z
  .tuple([
    z.number().finite().min(-180).max(180),
    z.number().finite().min(-90).max(90),
    z.number().finite().min(-180).max(180),
    z.number().finite().min(-90).max(90),
  ])
  .refine(([w, s, e, n]) => s <= n && w !== e, {
    message: 'BoundingBox requires south <= north and west !== east',
  });
export type BoundingBox = z.infer<typeof boundingBoxSchema>;

/** Historical breadcrumb point in WGS84 with UTC ISO-8601 timestamp. */
export const trailPointSchema = z.object({
  lon: z.number().finite().min(-180).max(180),
  lat: z.number().finite().min(-90).max(90),
  altitudeMeters: z.number().finite().optional(),
  timestamp: z.string().datetime(),
});
export type TrailPoint = z.infer<typeof trailPointSchema>;

/** Operational status of a tracked entity. */
export const entityStatusSchema = z.enum(['active', 'stale', 'alert']);
export type EntityStatus = z.infer<typeof entityStatusSchema>;

/** Base GeoJSON properties required for every normalized OSINT entity. */
export const baseEntityPropertiesSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  category: layerCategorySchema,
  label: z.string().min(1),
  timestamp: z.string().datetime(),
  headingDeg: z.number().finite().min(0).max(360).optional(),
  speedKnots: z.number().finite().min(0).optional(),
  altitudeMeters: z.number().finite().optional(),
  status: entityStatusSchema.optional(),
  trail: z.array(trailPointSchema).optional(),
  sourceAttribution: z.string().min(1),
  metadata: z.record(z.unknown()),
});

export type BaseEntityProperties<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
> = Omit<z.infer<typeof baseEntityPropertiesSchema>, 'metadata'> & {
  metadata: TMetadata;
};

const positionSchema = z
  .tuple([z.number().finite(), z.number().finite()])
  .rest(z.number().finite());

/** Zod schema validating standard GeoJSON geometries used by OpenArgos layers. */
export const geoJsonGeometrySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('Point'),
    coordinates: positionSchema,
  }),
  z.object({
    type: z.literal('MultiPoint'),
    coordinates: z.array(positionSchema),
  }),
  z.object({
    type: z.literal('LineString'),
    coordinates: z.array(positionSchema).min(2),
  }),
  z.object({
    type: z.literal('MultiLineString'),
    coordinates: z.array(z.array(positionSchema).min(2)).min(1),
  }),
  z.object({
    type: z.literal('Polygon'),
    coordinates: z.array(z.array(positionSchema).min(4)).min(1),
  }),
]);

/** Runtime Zod schema for a single normalized OSINT GeoJSON Feature. */
export const geoEntityFeatureSchema = z.object({
  type: z.literal('Feature'),
  id: z.union([z.string(), z.number()]).optional(),
  geometry: geoJsonGeometrySchema,
  properties: baseEntityPropertiesSchema,
});

/** Runtime Zod schema for a normalized OSINT GeoJSON FeatureCollection. */
export const entityCollectionSchema = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(geoEntityFeatureSchema),
});

export type GeoEntityFeature<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
  TGeom extends Geometry = Geometry,
> = Feature<TGeom, BaseEntityProperties<TMetadata>>;

export type EntityCollection<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
> = FeatureCollection<Geometry, BaseEntityProperties<TMetadata>>;

/** Declarative filter metadata enabling zero-code UI & BFF filtering for any provider. */
export const layerFilterDefinitionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(['boolean', 'select', 'range', 'search']),
  /** Dot-path into feature.properties (e.g. 'altitudeMeters', 'metadata.vesselType'). */
  field: z.string().min(1).optional(),
  /** Optional list of dot-paths matched for 'search' filters (defaults to ['label', 'id']). */
  searchFields: z.array(z.string().min(1)).optional(),
  /** Comparison operator for range/boolean/select filters. */
  operator: z.enum(['contains', 'eq', 'gte', 'lte']).optional(),
  options: z
    .array(
      z.object({
        value: z.string(),
        label: z.string(),
      }),
    )
    .optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
});
export type LayerFilterDefinition = z.infer<typeof layerFilterDefinitionSchema>;

/** Primitive filter values passed by clients or REST/WS queries. */
export const filterValuesSchema = z.record(
  z.union([z.string(), z.number(), z.boolean()]),
);
export type FilterValues = z.infer<typeof filterValuesSchema>;

/** Declarative rendering hints so new providers render automatically on the globe. */
export const layerStyleHintSchema = z.object({
  color: z.string().min(1),
  icon: z.enum([
    'plane',
    'ship',
    'camera',
    'satellite',
    'hazard',
    'flame',
    'aurora',
    'cable',
    'dot',
  ]),
  clusterable: z.boolean().optional(),
  rotateByHeading: z.boolean().optional(),
  showTrailOnSelect: z.boolean().optional(),
});
export type LayerStyleHint = z.infer<typeof layerStyleHintSchema>;

/** Upstream attribution and license metadata required for every public OSINT provider. */
export const providerAttributionSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
  license: z.string().min(1),
});
export type ProviderAttribution = z.infer<typeof providerAttributionSchema>;

/** Feature capabilities advertised by a DataLayerProvider. */
export const providerCapabilitiesSchema = z.object({
  supportsBbox: z.boolean(),
  supportsTrails: z.boolean(),
  supportsDetailFetch: z.boolean(),
  supportsDemoMode: z.boolean(),
  rateLimitPerMin: z.number().int().positive().optional(),
});
export type ProviderCapabilities = z.infer<typeof providerCapabilitiesSchema>;

/** Live health and mode status of a DataLayerProvider. */
export const providerHealthSchema = z.object({
  status: z.enum(['ok', 'degraded', 'offline', 'demo']),
  lastUpdated: z.string().datetime().nullable(),
  entityCount: z.number().int().nonnegative(),
  message: z.string().optional(),
});
export type ProviderHealth = z.infer<typeof providerHealthSchema>;

/** Serializable layer descriptor sent from the BFF to clients. */
export const layerDescriptorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  category: layerCategorySchema,
  transport: transportModeSchema,
  pollIntervalMs: z.number().int().positive().optional(),
  attribution: providerAttributionSchema,
  capabilities: providerCapabilitiesSchema,
  filters: z.array(layerFilterDefinitionSchema),
  styleHint: layerStyleHintSchema,
  health: providerHealthSchema,
});
export type LayerDescriptor = z.infer<typeof layerDescriptorSchema>;

/** Runtime schema for `GET /api/layers` responses. */
export const layersCatalogResponseSchema = z.object({
  demoMode: z.boolean(),
  layers: z.array(layerDescriptorSchema),
});
export type LayersCatalogResponse = z.infer<typeof layersCatalogResponseSchema>;

/** Runtime schema for `GET /api/layers/:layerId/snapshot` responses. */
export const layerSnapshotResponseSchema = z.object({
  layerId: z.string().min(1),
  demoMode: z.boolean(),
  timestamp: z.string().datetime(),
  data: entityCollectionSchema,
});
export type LayerSnapshotResponse = z.infer<typeof layerSnapshotResponseSchema>;

/** Response of `GET /api/layers/:layerId/entities/:entityId`. */
export const entityDetailResponseSchema = z.object({
  layerId: z.string(),
  entity: geoEntityFeatureSchema,
});
