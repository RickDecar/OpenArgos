import { z } from 'zod';
import {
  boundingBoxSchema,
  entityCollectionSchema,
  filterValuesSchema,
  geoEntityFeatureSchema,
  layerDescriptorSchema,
  providerHealthSchema,
} from '../schemas/entity.js';
import type {
  EntityCollection,
  GeoEntityFeature,
  LayerDescriptor,
  ProviderHealth,
} from '../schemas/entity.js';

/** Maximum number of layer IDs permitted in a single client WebSocket frame. */
export const MAX_WS_LAYER_IDS = 32;

/** Runtime Zod schema for client-to-server WebSocket frames. */
export const clientWsMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    layerIds: z.array(z.string().min(1).max(64)).min(1).max(MAX_WS_LAYER_IDS),
    /** Viewport bbox shared across subscribed layers; pass `null` to clear an active bbox filter. */
    bbox: boundingBoxSchema.nullable().optional(),
    filters: z.record(filterValuesSchema).optional(),
  }),
  z.object({
    type: z.literal('unsubscribe'),
    layerIds: z.array(z.string().min(1).max(64)).min(1).max(MAX_WS_LAYER_IDS),
  }),
  z.object({
    type: z.literal('ping'),
    timestamp: z.number().finite(),
  }),
]);
export type ClientWsMessage = z.infer<typeof clientWsMessageSchema>;

/** Runtime Zod schema for server-to-client WebSocket frames. */
export const serverWsMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('layers:catalog'),
    demoMode: z.boolean(),
    layers: z.array(layerDescriptorSchema),
  }),
  z.object({
    type: z.literal('layer:snapshot'),
    layerId: z.string().min(1),
    data: entityCollectionSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    type: z.literal('layer:upsert'),
    layerId: z.string().min(1),
    features: z.array(geoEntityFeatureSchema),
    timestamp: z.string().datetime(),
  }),
  z.object({
    type: z.literal('layer:remove'),
    layerId: z.string().min(1),
    entityIds: z.array(z.string().min(1)),
    timestamp: z.string().datetime(),
  }),
  z.object({
    type: z.literal('layer:health'),
    layerId: z.string().min(1),
    health: providerHealthSchema,
  }),
  z.object({
    type: z.literal('pong'),
    timestamp: z.number().finite(),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string().min(1),
    message: z.string().min(1),
  }),
]);

export type ServerWsMessage =
  | {
      type: 'layers:catalog';
      demoMode: boolean;
      layers: LayerDescriptor[];
    }
  | {
      type: 'layer:snapshot';
      layerId: string;
      data: EntityCollection;
      timestamp: string;
    }
  | {
      type: 'layer:upsert';
      layerId: string;
      features: GeoEntityFeature[];
      timestamp: string;
    }
  | {
      type: 'layer:remove';
      layerId: string;
      entityIds: string[];
      timestamp: string;
    }
  | {
      type: 'layer:health';
      layerId: string;
      health: ProviderHealth;
    }
  | {
      type: 'pong';
      timestamp: number;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };
