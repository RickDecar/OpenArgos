import type maplibregl from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import {
  areaCenter,
  unwrapLongitudes,
  type Annotation,
  type LonLat,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useAnnotationStore, type AnnotationState } from './useAnnotationStore';

const SOURCE_ID = 'annotations';
const LAYER_IDS = [
  'annotation-fill',
  'annotation-line',
  'annotation-nodes',
  'annotation-labels',
] as const;
const COLOR = '#22d3ee';

function pointFeature(point: LonLat, label: string, node = true): Feature {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
    properties: { label, node },
  };
}

function pathFeatures(ring: readonly LonLat[], closed: boolean): Feature[] {
  if (ring.length < 2) return [];
  const coordinates = unwrapLongitudes(closed ? [...ring, ring[0]!] : ring);
  return [
    {
      type: 'Feature',
      geometry: closed
        ? { type: 'Polygon', coordinates: [coordinates] }
        : { type: 'LineString', coordinates },
      properties: {},
    },
  ];
}

/** Map features for saved annotations plus the drawing in progress. */
export function buildAnnotationOverlay(
  annotations: readonly Annotation[],
  draft: AnnotationState['draft'],
): FeatureCollection {
  const features = annotations.flatMap((a) =>
    a.kind === 'note'
      ? [pointFeature(a.point, a.text.slice(0, 40))]
      : // A separate anchor: labelling the polygon repeats the name on every tile.
        [...pathFeatures(a.ring, true), pointFeature(areaCenter(a.ring), a.name, false)],
  );
  if (draft) {
    features.push(...draft.points.map((p) => pointFeature(p, '')));
    if (draft.kind === 'area') features.push(...pathFeatures(draft.points, false));
  }
  return { type: 'FeatureCollection', features };
}

/** Draws annotations on a map with a loaded style and collects drawing clicks. */
export function attachAnnotationOverlay(map: maplibregl.Map): {
  raise: () => void;
  dispose: () => void;
} {
  const isGlobe = () => useWorkbenchStore.getState().activeMode !== 'wayback';
  const isDrawing = () =>
    useAnnotationStore.getState().draft !== null &&
    useWorkbenchStore.getState().activeMode === 'globe';

  const ensureLayers = () => {
    if (map.getSource(SOURCE_ID)) return;
    map.addSource(SOURCE_ID, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    map.addLayer({
      id: 'annotation-fill',
      type: 'fill',
      source: SOURCE_ID,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': COLOR, 'fill-opacity': 0.12 },
    });
    map.addLayer({
      id: 'annotation-line',
      type: 'line',
      source: SOURCE_ID,
      filter: ['!=', ['geometry-type'], 'Point'],
      paint: { 'line-color': COLOR, 'line-width': 2 },
    });
    map.addLayer({
      id: 'annotation-nodes',
      type: 'circle',
      source: SOURCE_ID,
      filter: ['all', ['==', ['geometry-type'], 'Point'], ['get', 'node']],
      paint: {
        'circle-radius': 4.5,
        'circle-color': COLOR,
        'circle-stroke-color': '#020617',
        'circle-stroke-width': 1.5,
      },
    });
    map.addLayer({
      id: 'annotation-labels',
      type: 'symbol',
      source: SOURCE_ID,
      filter: ['==', ['geometry-type'], 'Point'],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-offset': [0, 1.2],
      },
      paint: {
        'text-color': '#a5f3fc',
        'text-halo-color': '#020617',
        'text-halo-width': 1.2,
      },
    });
  };

  const render = () => {
    if (!isGlobe()) return;
    ensureLayers();
    const { annotations, draft } = useAnnotationStore.getState();
    const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildAnnotationOverlay(annotations, draft));
    if (draft) map.getCanvas().style.cursor = 'crosshair';
  };

  const onClick = (e: maplibregl.MapMouseEvent) => {
    if (!isDrawing()) return;
    const point = e.lngLat.wrap();
    useAnnotationStore.getState().addDraftPoint({ lon: point.lng, lat: point.lat });
  };

  map.on('click', onClick);
  const unsubAnnotations = useAnnotationStore.subscribe((state, prev) => {
    if (state.draft !== prev.draft && !state.draft) map.getCanvas().style.cursor = '';
    if (state.annotations !== prev.annotations || state.draft !== prev.draft) render();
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
      map.off('click', onClick);
      map.getCanvas().style.cursor = '';
      unsubAnnotations();
      unsubWorkbench();
    },
  };
}
