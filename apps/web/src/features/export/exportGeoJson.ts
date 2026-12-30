import type { Feature, FeatureCollection } from 'geojson';
import {
  APP_VERSION,
  applyLayerFilters,
  type ProviderAttribution,
} from '@openargos/shared';
import { trailOf, useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useChronoStore } from '../chronolocation/useChronoStore';

export interface ExportedGeoJsonMetadata {
  generator: string;
  exportedAt: string;
  mode: string;
  demoMode: boolean;
  dataMode: 'demo' | 'mixed' | 'live';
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
  const exportedAt = now.toISOString();
  const features: Feature[] = [];
  const sources: ExportedGeoJsonMetadata['sources'] = [];

  for (const layer of state.layers) {
    if (state.enabledLayers[layer.id] === false) continue;
    const simulated = layer.health.status === 'demo';
    const collection = state.layerData[layer.id];
    const filtered = collection
      ? applyLayerFilters(
          collection.features,
          layer.filters,
          state.layerFilters[layer.id],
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

  const demoCount = sources.filter((s) => s.simulated).length;
  const liveCount = sources.filter(
    (s) => !s.simulated && (s.status === 'ok' || s.status === 'degraded'),
  ).length;
  const dataMode: 'demo' | 'mixed' | 'live' =
    demoCount > 0 && liveCount > 0
      ? 'mixed'
      : demoCount > 0 || (sources.length === 0 && state.demoMode)
        ? 'demo'
        : 'live';

  return {
    type: 'FeatureCollection',
    metadata: {
      generator: `OpenArgos v${APP_VERSION}`,
      exportedAt,
      mode: state.activeMode,
      demoMode: dataMode !== 'live',
      dataMode,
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
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { filename, featureCount: payload.metadata.featureCount };
}
