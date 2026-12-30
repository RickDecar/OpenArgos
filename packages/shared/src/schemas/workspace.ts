import { z } from 'zod';
import { annotationSchema } from './annotation.js';
import { filterValuesSchema } from './entity.js';
import {
  permalinkModeSchema,
  permalinkProjectionSchema,
  timelineWindowSchema,
  waybackModeSchema,
  MAX_MEASURE_PERMALINK_POINTS,
} from './permalink.js';

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_FEATURES_PER_LAYER = 5_000;
export const MAX_IMPORT_VERTICES_PER_LAYER = 50_000;
export const MAX_IMPORTED_LAYERS = 10;
export const MAX_TOTAL_IMPORTED_FEATURES = 15_000;
export const MAX_TOTAL_IMPORTED_VERTICES = 150_000;
export const MAX_IMPORT_NESTING_DEPTH = 20;
export const MAX_SAVED_SESSIONS = 20;
export const MAX_SESSION_NAME = 80;
export const MAX_SESSION_IMPORT_BYTES = 1_500_000;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const safeIdentifierKeySchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9._:-]+$/)
  .refine((key) => !FORBIDDEN_KEYS.has(key), { message: 'Forbidden object key' });

export const importedLayerFormatSchema = z.enum(['geojson', 'kml', 'gpx']);
export type ImportedLayerFormat = z.infer<typeof importedLayerFormatSchema>;

const wgs84PosSchema = z
  .tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)])
  .rest(z.number().finite());

export const importedGeometrySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: wgs84PosSchema }).strict(),
  z
    .object({
      type: z.literal('MultiPoint'),
      coordinates: z.array(wgs84PosSchema).min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal('LineString'),
      coordinates: z.array(wgs84PosSchema).min(2),
    })
    .strict(),
  z
    .object({
      type: z.literal('MultiLineString'),
      coordinates: z.array(z.array(wgs84PosSchema).min(2)).min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal('Polygon'),
      coordinates: z.array(z.array(wgs84PosSchema).min(4)).min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal('MultiPolygon'),
      coordinates: z.array(z.array(z.array(wgs84PosSchema).min(4)).min(1)).min(1),
    })
    .strict(),
]);
export type ImportedGeometry = z.infer<typeof importedGeometrySchema>;

/** Counts total coordinate vertices across any supported GeoJSON geometry. */
export function countGeometryVertices(geom: ImportedGeometry): number {
  if (geom.type === 'Point') return 1;
  if (geom.type === 'MultiPoint' || geom.type === 'LineString') {
    return geom.coordinates.length;
  }
  if (geom.type === 'MultiLineString' || geom.type === 'Polygon') {
    let total = 0;
    for (const ring of geom.coordinates) total += ring.length;
    return total;
  }
  let total = 0;
  for (const poly of geom.coordinates) {
    for (const ring of poly) total += ring.length;
  }
  return total;
}

export const importedFeatureSchema = z
  .object({
    type: z.literal('Feature'),
    id: z.string().min(1).max(120),
    geometry: importedGeometrySchema,
    properties: z
      .object({
        name: z.string().max(160),
        description: z.string().max(600).optional(),
        timestamp: z.string().max(64).optional(),
        sourceFormat: importedLayerFormatSchema,
        simulated: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();
export type ImportedFeature = z.infer<typeof importedFeatureSchema>;

/** Counts total coordinate vertices across an array of imported features. */
export function countFeaturesVertices(features: readonly ImportedFeature[]): number {
  let total = 0;
  for (const f of features) total += countGeometryVertices(f.geometry);
  return total;
}

export const importedLayerSchema = z
  .object({
    id: safeIdentifierKeySchema,
    name: z.string().min(1).max(120),
    format: importedLayerFormatSchema,
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    visible: z.boolean(),
    featureCount: z.number().int().nonnegative(),
    vertexCount: z.number().int().nonnegative().max(MAX_IMPORT_VERTICES_PER_LAYER),
    droppedCount: z.number().int().nonnegative(),
    truncated: z.boolean(),
    containsDemoData: z.boolean().optional(),
    createdAt: z.string().datetime(),
    bounds: z
      .tuple([
        z.number().finite().min(-180).max(180),
        z.number().finite().min(-90).max(90),
        z.number().finite().min(-180).max(180),
        z.number().finite().min(-90).max(90),
      ])
      .nullable(),
    features: z.array(importedFeatureSchema).max(MAX_IMPORT_FEATURES_PER_LAYER),
  })
  .strict()
  .superRefine((layer, ctx) => {
    if (layer.featureCount !== layer.features.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'featureCount must match features.length',
        path: ['featureCount'],
      });
    }
    const actualVertices = countFeaturesVertices(layer.features);
    if (actualVertices > MAX_IMPORT_VERTICES_PER_LAYER) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Layer exceeds ${MAX_IMPORT_VERTICES_PER_LAYER} vertex cap`,
        path: ['features'],
      });
    }
    if (layer.vertexCount !== actualVertices) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'vertexCount must match geometry vertex total',
        path: ['vertexCount'],
      });
    }
  });
export type ImportedLayer = z.infer<typeof importedLayerSchema>;

const lonLatSchema = z
  .object({
    lon: z.number().finite().min(-180).max(180),
    lat: z.number().finite().min(-90).max(90),
  })
  .strict();

export const workspaceSnapshotSchema = z
  .object({
    activeMode: permalinkModeSchema,
    cameraPose: z
      .object({
        lon: z.number().finite().min(-180).max(180),
        lat: z.number().finite().min(-90).max(90),
        zoom: z.number().finite().min(0).max(22),
        pitch: z.number().finite().min(0).max(75),
        bearing: z.number().finite().min(-180).max(180),
      })
      .strict(),
    projection: permalinkProjectionSchema,
    buildings3dEnabled: z.boolean(),
    terrain3dEnabled: z.boolean(),
    clusteringEnabled: z.boolean(),
    enabledLayers: z.record(safeIdentifierKeySchema, z.boolean()),
    layerFilters: z.record(safeIdentifierKeySchema, filterValuesSchema),
    annotations: z.array(annotationSchema).max(100),
    measurePoints: z.array(lonLatSchema).max(MAX_MEASURE_PERMALINK_POINTS),
    chrono: z
      .object({
        target: lonLatSchema.nullable(),
        timeMs: z.number().finite(),
        objectHeightMeters: z.number().finite().min(0).max(1000),
      })
      .strict(),
    wayback: z
      .object({
        beforeReleaseNum: z.number().int().positive().nullable(),
        afterReleaseNum: z.number().int().positive().nullable(),
        swipe: z.number().int().min(0).max(100),
        mode: waybackModeSchema,
        opacity: z.number().int().min(0).max(100),
      })
      .strict(),
    timeline: z
      .object({
        window: timelineWindowSchema,
        mode: z.enum(['live', 'playback']),
        cursorMs: z.number().finite().nullable(),
      })
      .strict(),
  })
  .strict();
export type WorkspaceSnapshot = z.infer<typeof workspaceSnapshotSchema>;

function validateImportedLayersTotals(
  layers: readonly ImportedLayer[],
  ctx: z.RefinementCtx,
): void {
  let totalFeatures = 0;
  let totalVertices = 0;
  for (const layer of layers) {
    totalFeatures += layer.features.length;
    totalVertices += layer.vertexCount;
  }
  if (totalFeatures > MAX_TOTAL_IMPORTED_FEATURES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Total imported features exceed ${MAX_TOTAL_IMPORTED_FEATURES}`,
      path: ['importedLayers'],
    });
  }
  if (totalVertices > MAX_TOTAL_IMPORTED_VERTICES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Total imported vertices exceed ${MAX_TOTAL_IMPORTED_VERTICES}`,
      path: ['importedLayers'],
    });
  }
}

export const savedSessionSchema = z
  .object({
    id: safeIdentifierKeySchema,
    name: z.string().trim().min(1).max(MAX_SESSION_NAME),
    savedAt: z.string().datetime(),
    schemaVersion: z.literal(1),
    workspace: workspaceSnapshotSchema,
    importedLayers: z.array(importedLayerSchema).max(MAX_IMPORTED_LAYERS),
    omittedImportedLayers: z.boolean().optional(),
    containsDemoData: z.boolean().optional(),
  })
  .strict()
  .superRefine((session, ctx) => {
    validateImportedLayersTotals(session.importedLayers, ctx);
  });
export type SavedSession = z.infer<typeof savedSessionSchema>;

const telemetrySummarySchema = z
  .object({
    featureCount: z.number().int().nonnegative(),
    demoMode: z.boolean(),
    dataMode: z.enum(['demo', 'mixed', 'live']),
    exportedAt: z.string().datetime(),
    sources: z
      .array(
        z
          .object({
            id: safeIdentifierKeySchema,
            name: z.string().min(1).max(120),
            status: z.enum(['ok', 'degraded', 'offline', 'demo']),
            simulated: z.boolean(),
            attribution: z.string().max(160).optional(),
          })
          .strict(),
      )
      .max(64),
  })
  .strict();

export const investigationBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    type: z.literal('openargos-investigation-bundle'),
    metadata: z
      .object({
        generator: z.string().min(1).max(80),
        exportedAt: z.string().datetime(),
        sessionName: z.string().max(MAX_SESSION_NAME).optional(),
        demoMode: z.boolean(),
        dataMode: z.enum(['demo', 'mixed', 'live']),
      })
      .strict(),
    workspace: workspaceSnapshotSchema,
    importedLayers: z.array(importedLayerSchema).max(MAX_IMPORTED_LAYERS),
    telemetrySummary: telemetrySummarySchema.optional(),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    validateImportedLayersTotals(bundle.importedLayers, ctx);
  });
export type InvestigationBundle = z.infer<typeof investigationBundleSchema>;
