import type { Feature, FeatureCollection } from 'geojson';
import {
  APP_VERSION,
  METERS_PER_NAUTICAL_MILE,
  areaToPolygons,
  distanceMeters,
  greatCirclePoints,
  initialBearingDeg,
  splitAntimeridianLine,
  type ProviderAttribution,
  type TimelineWindow,
} from '@openargos/shared';
import { trailOf, useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useChronoStore } from '../chronolocation/useChronoStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useTimelineStore } from '../timeline/useTimelineStore';
import { useWorkspaceStore } from '../workspace/useWorkspaceStore';
import { resolveVisibleLayerFeatures } from '../timeline/timelineProjector';

export interface ExportedGeoJsonMetadata {
  generator: string;
  exportedAt: string;
  mode: string;
  demoMode: boolean;
  dataMode: 'demo' | 'mixed' | 'live';
  timeline?: {
    mode: 'live' | 'playback';
    window: TimelineWindow;
    at: string;
  };
  camera: {
    lon: number;
    lat: number;
    zoom: number;
    pitch: number;
    bearing: number;
    projection: string;
  };
  featureCount: number;
  sources: Array<{
    id: string;
    name: string;
    status: 'ok' | 'degraded' | 'offline' | 'demo';
    simulated: boolean;
    attribution: ProviderAttribution;
  }>;
}

export interface OpenArgosGeoJsonExport extends FeatureCollection {
  metadata: ExportedGeoJsonMetadata;
}

/**
 * Builds a standards-compliant GeoJSON FeatureCollection containing all currently enabled
 * and filtered OSINT entities (plus Sun & Shadow geometry when in chronolocation mode),
 * preserving WGS84 `[lon, lat]` coordinates, UTC timestamps, explicit provider attribution,
 * and honest `simulated`/`demoMode` markings so simulated data is never mistaken for live intel.
 */
export async function buildExportGeoJson(
  now = new Date(),
): Promise<OpenArgosGeoJsonExport> {
  const state = useWorkbenchStore.getState();
  const timeline = useTimelineStore.getState();
  const exportedAt = now.toISOString();
  const features: Feature[] = [];
  const sources: ExportedGeoJsonMetadata['sources'] = [];

  for (const layer of state.layers) {
    if (state.enabledLayers[layer.id] === false) continue;
    const simulated = layer.health.status === 'demo';
    const collection = state.layerData[layer.id];
    const filtered = collection
      ? resolveVisibleLayerFeatures(
          layer,
          collection.features,
          state.layerFilters[layer.id],
          timeline,
          now.getTime(),
        )
      : [];

    sources.push({
      id: layer.id,
      name: layer.name,
      status: layer.health.status,
      simulated,
      attribution: simulated
        ? {
            name: `${layer.attribution.name} (SIMULATED DEMO FIXTURE)`,
            url: layer.attribution.url,
            license: layer.attribution.license,
          }
        : layer.attribution,
    });

    for (const feature of filtered) {
      const trail = trailOf(state.selectedTrail, feature);
      features.push({
        type: 'Feature',
        id: feature.id ?? feature.properties.id,
        geometry: feature.geometry,
        properties: {
          ...feature.properties,
          ...(trail ? { trail } : {}),
          simulated,
          sourceLicense: layer.attribution.license,
          sourceUrl: layer.attribution.url,
        },
      });
    }
  }

  if (state.activeMode === 'chronolocation') {
    const { buildOverlay } = await import('../chronolocation/shadowOverlay');
    const chrono = useChronoStore.getState();
    const target = chrono.target ?? {
      lon: state.cameraPose.lon,
      lat: state.cameraPose.lat,
    };
    const overlay = buildOverlay(target, chrono.timeMs, chrono.objectHeightMeters, 150);
    const chronoTimestamp = new Date(chrono.timeMs).toISOString();

    sources.push({
      id: 'sun-shadow-chronolocation',
      name: 'Sun & Shadow Chronolocation',
      status: 'ok',
      simulated: false,
      attribution: {
        name: 'OpenArgos SunCalc Engine',
        url: 'https://github.com/mourner/suncalc',
        license: 'BSD-2-Clause',
      },
    });

    for (const feat of overlay.features) {
      features.push({
        ...feat,
        properties: {
          ...(feat.properties ?? {}),
          providerId: 'sun-shadow-chronolocation',
          simulated: false,
          timestamp: chronoTimestamp,
          sourceAttribution: 'OpenArgos SunCalc Engine (BSD-2-Clause)',
        },
      });
    }
  }

  const measure = useMeasureStore.getState();
  if (state.activeMode === 'globe' && measure.active && measure.points.length >= 2) {
    const segments = measure.points.slice(1).map((to, idx) => {
      const from = measure.points[idx] ?? to;
      return {
        index: idx + 1,
        from: [from.lon, from.lat],
        to: [to.lon, to.lat],
        distanceMeters: Math.round(distanceMeters(from, to)),
        initialBearingDeg: Number(initialBearingDeg(from, to).toFixed(1)),
      };
    });
    const totalDistanceMeters = segments.reduce((sum, s) => sum + s.distanceMeters, 0);
    const densifiedPath = measure.points.slice(1).flatMap((to, idx) => {
      const from = measure.points[idx] ?? to;
      const arc = greatCirclePoints(from, to);
      return idx === 0 ? arc : arc.slice(1);
    });
    const splitLines = splitAntimeridianLine(densifiedPath);
    const rulerGeometry: Feature['geometry'] =
      splitLines.length > 1
        ? { type: 'MultiLineString', coordinates: splitLines }
        : {
            type: 'LineString',
            coordinates: splitLines[0] ?? measure.points.map((p) => [p.lon, p.lat]),
          };

    sources.push({
      id: 'geodesic-measure',
      name: 'Geodesic Ruler',
      status: 'ok',
      simulated: false,
      attribution: {
        name: 'OpenArgos Geodesic Engine',
        url: 'https://github.com/RickDecar/OpenArgos',
        license: 'MIT',
      },
    });

    features.push({
      type: 'Feature',
      id: 'geodesic-measurement',
      geometry: rulerGeometry,
      properties: {
        providerId: 'geodesic-measure',
        simulated: false,
        timestamp: exportedAt,
        pointCount: measure.points.length,
        totalDistanceMeters,
        totalDistanceKm: Number((totalDistanceMeters / 1000).toFixed(3)),
        totalDistanceNm: Number(
          (totalDistanceMeters / METERS_PER_NAUTICAL_MILE).toFixed(3),
        ),
        segments,
        sourceAttribution: 'OpenArgos Geodesic Engine (WGS84 Great-Circle, MIT)',
      },
    });
  }

  const { annotations } = useAnnotationStore.getState();
  if (annotations.length > 0) {
    sources.push({
      id: 'analyst-annotations',
      name: 'Analyst Annotations',
      status: 'ok',
      simulated: false,
      attribution: {
        name: 'Local analyst input',
        url: 'https://github.com/RickDecar/OpenArgos',
        license: 'User-provided',
      },
    });
    for (const annotation of annotations) {
      let geometry: Feature['geometry'];
      if (annotation.kind === 'note') {
        const { lon, lat } = annotation.point;
        geometry = { type: 'Point', coordinates: [lon, lat] };
      } else {
        const polygons = areaToPolygons(annotation.ring);
        // Areas saved before v1.5.1 may enclose nothing.
        if (polygons.length === 0) continue;
        geometry =
          polygons.length === 1
            ? { type: 'Polygon', coordinates: polygons }
            : { type: 'MultiPolygon', coordinates: polygons.map((ring) => [ring]) };
      }
      features.push({
        type: 'Feature',
        id: annotation.id,
        geometry,
        properties: {
          providerId: 'analyst-annotations',
          kind: annotation.kind,
          title: annotation.kind === 'note' ? annotation.text : annotation.name,
          simulated: false,
          timestamp: annotation.createdAt,
          sourceAttribution: 'Local analyst input',
        },
      });
    }
  }

  // Visible local analyst imported layers (explicitly separated from live telemetry, preserving DEMO provenance)
  const importedLayers = useWorkspaceStore
    .getState()
    .importedLayers.filter((l) => l.visible);
  const importedSourceIds = new Set<string>();
  for (const imp of importedLayers) {
    const srcId = `local-import:${imp.id}`;
    importedSourceIds.add(srcId);
    const hasDemo = Boolean(imp.containsDemoData);
    sources.push({
      id: srcId,
      name: `Local import: ${imp.name}`,
      status: hasDemo ? 'demo' : 'ok',
      simulated: hasDemo,
      attribution: {
        name: hasDemo
          ? `Local analyst import (${imp.name}) [CONTAINS SIMULATED DEMO DATA]`
          : `Local analyst import (${imp.name})`,
        url: 'https://github.com/RickDecar/OpenArgos',
        license: 'User-provided local file',
      },
    });
    for (const feat of imp.features) {
      const featSim = Boolean(hasDemo || feat.properties.simulated);
      features.push({
        type: 'Feature',
        id: `${srcId}:${feat.id}`,
        geometry: feat.geometry,
        properties: {
          providerId: srcId,
          provenance: 'local-import',
          layerName: imp.name,
          sourceFormat: feat.properties.sourceFormat,
          name: feat.properties.name,
          ...(feat.properties.description
            ? { description: feat.properties.description }
            : {}),
          ...(feat.properties.timestamp ? { timestamp: feat.properties.timestamp } : {}),
          simulated: featSim,
          sourceAttribution: featSim
            ? `Local analyst import (${imp.name}) [SIMULATED DEMO]`
            : `Local analyst import (${imp.name})`,
        },
      });
    }
  }

  // Client-side analytical overlays (Sun & Shadow, Geodesic Ruler, non-DEMO local imports)
  // must not mask DEMO telemetry as "mixed", whereas DEMO local imports DO keep DEMO honest.
  const overlayIds = new Set([
    'sun-shadow-chronolocation',
    'geodesic-measure',
    'analyst-annotations',
  ]);
  const telemetrySources = sources.filter(
    (s) => !overlayIds.has(s.id) && (!importedSourceIds.has(s.id) || s.simulated),
  );
  const modeSources = telemetrySources.length > 0 ? telemetrySources : sources;
  const demoCount = modeSources.filter((s) => s.simulated).length;
  const liveCount = modeSources.filter(
    (s) => !s.simulated && (s.status === 'ok' || s.status === 'degraded'),
  ).length;
  const dataMode: 'demo' | 'mixed' | 'live' =
    demoCount > 0 && liveCount > 0
      ? 'mixed'
      : demoCount > 0 || (modeSources.length === 0 && state.demoMode)
        ? 'demo'
        : 'live';

  const timelineMeta =
    timeline.mode === 'playback' && timeline.cursorMs !== null
      ? {
          mode: 'playback' as const,
          window: timeline.window,
          at: new Date(timeline.cursorMs).toISOString(),
        }
      : timeline.open
        ? {
            mode: 'live' as const,
            window: timeline.window,
            at: exportedAt,
          }
        : undefined;

  return {
    type: 'FeatureCollection',
    metadata: {
      generator: `OpenArgos v${APP_VERSION}`,
      exportedAt,
      mode: state.activeMode,
      demoMode: dataMode !== 'live',
      dataMode,
      ...(timelineMeta ? { timeline: timelineMeta } : {}),
      camera: {
        ...state.cameraPose,
        projection: state.projection,
      },
      featureCount: features.length,
      sources,
    },
    features,
  };
}

/** Formats a filesystem-safe UTC timestamp slug (`YYYYMMDD-HHMMSSZ`). */
export function formatUtcFileStamp(date = new Date()): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

/** Triggers a browser file download for the current filtered GeoJSON export. */
export async function downloadGeoJson(): Promise<{
  filename: string;
  featureCount: number;
}> {
  const now = new Date();
  const payload = await buildExportGeoJson(now);
  const filename = `openargos-${formatUtcFileStamp(now)}.geojson`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/geo+json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { filename, featureCount: payload.metadata.featureCount };
}
