import type maplibregl from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import { greatCirclePoints, unwrapLongitudes, type LonLat } from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useMeasureStore } from './useMeasureStore';

const SOURCE_ID = 'measure';
const LAYER_IDS = ['measure-line', 'measure-nodes'] as const;

/** Great-circle path through all points plus one node per point. */
export function buildMeasureOverlay(points: readonly LonLat[]): FeatureCollection {
  const features: Feature[] = points.map((p) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    properties: {},
  }));
  const path = points.slice(1).flatMap((point, i) => {
    const arc = greatCirclePoints(points[i] ?? point, point);
    return i === 0 ? arc : arc.slice(1);
  });
  if (path.length >= 2) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: unwrapLongitudes(path) },
      properties: {},
    });
  }
  return { type: 'FeatureCollection', features };
}

/** Draws the ruler on a map with a loaded style and adds a point on each click. */
export function attachMeasureOverlay(map: maplibregl.Map): {
  raise: () => void;
  dispose: () => void;
} {
  const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
  const isActive = () =>
    useMeasureStore.getState().active &&
    useWorkbenchStore.getState().activeMode === 'globe';

  const ensureLayers = () => {
    if (!map.getSource(SOURCE_ID))
      map.addSource(SOURCE_ID, { type: 'geojson', data: empty });
    if (!map.getLayer('measure-line')) {
      map.addLayer({
        id: 'measure-line',
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': '#facc15', 'line-width': 2.5 },
      });
      map.addLayer({
        id: 'measure-nodes',
        type: 'circle',
        source: SOURCE_ID,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 4.5,
          'circle-color': '#facc15',
          'circle-stroke-color': '#020617',
          'circle-stroke-width': 1.5,
        },
      });
    }
  };

  const render = () => {
    const active = isActive();
    map.getCanvas().style.cursor = active ? 'crosshair' : '';
    if (active) ensureLayers();
    const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    source?.setData(
      active ? buildMeasureOverlay(useMeasureStore.getState().points) : empty,
    );
  };

  const onClick = (e: maplibregl.MapMouseEvent) => {
    if (!isActive()) return;
    const point = e.lngLat.wrap();
    useMeasureStore.getState().addPoint({ lon: point.lng, lat: point.lat });
  };

  map.on('click', onClick);
  const unsubMeasure = useMeasureStore.subscribe(render);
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
      unsubMeasure();
      unsubWorkbench();
    },
  };
}
