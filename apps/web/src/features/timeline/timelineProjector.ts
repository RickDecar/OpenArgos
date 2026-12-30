import {
  TIMELINE_WINDOW_MS,
  applyLayerFilters,
  type FilterValues,
  type GeoEntityFeature,
  type LayerDescriptor,
  type TimelineWindow,
} from '@openargos/shared';
import { clientHistoryBuffer } from './historyRecorder';

export interface TimelineProjectionContext {
  open: boolean;
  mode: 'live' | 'playback';
  window: TimelineWindow;
  cursorMs: number | null;
}

function projectSingleAtPlayback(
  layerId: string,
  feature: GeoEntityFeature,
  cursorMs: number,
  windowMs: number,
): GeoEntityFeature | null {
  if (
    feature.geometry.type === 'Point' &&
    clientHistoryBuffer.hasTrack(layerId, feature.properties.id)
  ) {
    const interp = clientHistoryBuffer.interpolateAt(
      layerId,
      feature.properties.id,
      cursorMs,
      windowMs,
    );
    if (!interp) return null;
    return {
      ...feature,
      geometry: {
        type: 'Point',
        coordinates: [interp.lon, interp.lat],
      },
      properties: {
        ...feature.properties,
        timestamp: interp.timestamp,
        ...(interp.headingDeg !== undefined ? { headingDeg: interp.headingDeg } : {}),
        ...(interp.altitudeMeters !== undefined
          ? { altitudeMeters: interp.altitudeMeters }
          : {}),
        trail: interp.trail,
      },
    };
  }

  if (
    feature.properties.category === 'cameras' ||
    feature.properties.category === 'infrastructure'
  ) {
    return feature;
  }

  const featMs = Date.parse(feature.properties.timestamp);
  if (!Number.isFinite(featMs)) return null;
  if (featMs > cursorMs || featMs < cursorMs - windowMs) return null;
  return feature;
}

/**
 * Single source of truth resolving which features of `layer` are visible at the
 * current live or playback timestamp, with declarative filters applied.
 * - Uses zero-allocation `clientHistoryBuffer.interpolateAt` (m1) and trims trails to `windowMs` (m2).
 * - Reconstructs archived entities that left the live viewport during playback (I1).
 */
export function resolveVisibleLayerFeatures(
  layer: LayerDescriptor,
  rawFeatures: readonly GeoEntityFeature[],
  filters: FilterValues | undefined,
  timeline: TimelineProjectionContext,
  nowMs = Date.now(),
): GeoEntityFeature[] {
  const windowMs = TIMELINE_WINDOW_MS[timeline.window];

  if (timeline.mode === 'playback' && timeline.cursorMs !== null) {
    const projected: GeoEntityFeature[] = [];
    const seenIds = new Set<string>();

    for (const feature of rawFeatures) {
      seenIds.add(feature.properties.id);
      const next = projectSingleAtPlayback(
        layer.id,
        feature,
        timeline.cursorMs,
        windowMs,
      );
      if (next) projected.push(next);
    }

    // Reconstruct entities recorded earlier in this session that vanished from live layerData (I1)
    const archived = clientHistoryBuffer.getArchivedFeaturesForLayer(layer.id, seenIds);
    for (const snap of archived) {
      const next = projectSingleAtPlayback(layer.id, snap, timeline.cursorMs, windowMs);
      if (next) projected.push(next);
    }

    return applyLayerFilters(projected, layer.filters, filters);
  }

  if (rawFeatures.length === 0) return [];

  if (timeline.open) {
    const cutoffMs = nowMs - windowMs;
    const windowed = rawFeatures.filter((feature) => {
      if (
        feature.properties.category === 'cameras' ||
        feature.properties.category === 'infrastructure'
      ) {
        return true;
      }
      if (layer.capabilities.supportsTrails) return true;
      const t = Date.parse(feature.properties.timestamp);
      return Number.isFinite(t) && t >= cutoffMs;
    });
    return applyLayerFilters(windowed, layer.filters, filters);
  }

  return applyLayerFilters(rawFeatures, layer.filters, filters);
}
