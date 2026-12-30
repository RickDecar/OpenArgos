import type maplibregl from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import type { ImportedLayer } from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { useWorkspaceStore } from './useWorkspaceStore';

const SOURCE_ID = 'local-imported-layers';
const LAYER_IDS = [
  'local-import-fill',
  'local-import-line',
  'local-import-points',
  'local-import-labels',
] as const;

/**
 * Builds a single MapLibre FeatureCollection from all visible local analyst layers.
 * Carries explicit provenance properties (`layerId`, `featureId`, `color`, `label`)
 * so imported layers are visually distinct from live OSINT telemetry icons (D5).
 */
export function buildImportedOverlayCollection(
  layers: readonly ImportedLayer[],
): FeatureCollection {
  const features: Feature[] = [];
  for (const layer of layers) {
    if (!layer.visible) continue;
    for (const feat of layer.features) {
      const isDemo = Boolean(layer.containsDemoData || feat.properties.simulated);
      const badge = isDemo ? '[LOCAL · DEMO]' : '[LOCAL]';
      features.push({
        type: 'Feature',
        id: `${layer.id}:${feat.id}`,
        geometry: feat.geometry,
        properties: {
          layerId: layer.id,
          featureId: feat.id,
          layerName: layer.name,
          color: layer.color,
          label: `${badge} ${feat.properties.name}`.slice(0, 56),
          simulated: isDemo,
        },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

/** Attaches visually distinct local analyst layers (dashed outlines + hollow rings) to the MapLibre map. */
export function attachImportedOverlay(map: maplibregl.Map): {
  raise: () => void;
  dispose: () => void;
} {
  const isGlobe = () => useWorkbenchStore.getState().activeMode !== 'wayback';
  const isToolActive = () =>
    useMeasureStore.getState().active || useAnnotationStore.getState().draft !== null;

  const ensureLayers = () => {
    if (map.getSource(SOURCE_ID)) return;
    map.addSource(SOURCE_ID, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    map.addLayer({
      id: 'local-import-fill',
      type: 'fill',
      source: SOURCE_ID,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'fill-color': ['get', 'color'],
        'fill-opacity': 0.16,
      },
    });
    map.addLayer({
      id: 'local-import-line',
      type: 'line',
      source: SOURCE_ID,
      filter: ['!=', ['geometry-type'], 'Point'],
      paint: {
        'line-color': ['get', 'color'],
        'line-width': 2.2,
        'line-dasharray': [4, 2],
      },
    });
    map.addLayer({
      id: 'local-import-points',
      type: 'circle',
      source: SOURCE_ID,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 6,
        'circle-color': '#020617',
        'circle-stroke-color': ['get', 'color'],
        'circle-stroke-width': 2.5,
      },
    });
    map.addLayer({
      id: 'local-import-labels',
      type: 'symbol',
      source: SOURCE_ID,
      filter: ['==', ['geometry-type'], 'Point'],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 10.5,
        'text-offset': [0, 1.35],
        'text-anchor': 'top',
      },
      paint: {
        'text-color': '#f5d0fe',
        'text-halo-color': '#020617',
        'text-halo-width': 1.4,
      },
    });
  };

  const render = () => {
    if (!isGlobe()) return;
    ensureLayers();
    const { importedLayers } = useWorkspaceStore.getState();
    const src = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    src?.setData(buildImportedOverlayCollection(importedLayers));
  };

  const onFeatureClick = (e: maplibregl.MapLayerMouseEvent) => {
    if (useWorkbenchStore.getState().activeMode !== 'globe' || isToolActive()) return;
    const hit = e.features?.[0];
    const layerId = hit?.properties?.layerId;
    const featureId = hit?.properties?.featureId;
    if (typeof layerId === 'string' && typeof featureId === 'string') {
      useWorkspaceStore.getState().selectImportedFeature({ layerId, featureId });
    }
  };

  const onEnter = () => {
    if (!isToolActive()) map.getCanvas().style.cursor = 'pointer';
  };
  const onLeave = () => {
    if (!isToolActive()) map.getCanvas().style.cursor = '';
  };

  ensureLayers();
  const interactiveIds = [
    'local-import-points',
    'local-import-line',
    'local-import-fill',
  ] as const;
  for (const id of interactiveIds) {
    map.on('click', id, onFeatureClick);
    map.on('mouseenter', id, onEnter);
    map.on('mouseleave', id, onLeave);
  }

  const unsubWorkspace = useWorkspaceStore.subscribe((state, prev) => {
    if (state.importedLayers !== prev.importedLayers) render();
  });
  const unsubWorkbench = useWorkbenchStore.subscribe((state, prev) => {
    if (state.activeMode !== prev.activeMode) render();
  });
  render();

  return {
    raise: () => {
      for (const id of LAYER_IDS) {
        if (map.getLayer(id)) map.moveLayer(id);
      }
    },
    dispose: () => {
      for (const id of interactiveIds) {
        map.off('click', id, onFeatureClick);
        map.off('mouseenter', id, onEnter);
        map.off('mouseleave', id, onLeave);
      }
      unsubWorkspace();
      unsubWorkbench();
    },
  };
}
