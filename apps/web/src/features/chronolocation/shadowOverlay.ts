import type maplibregl from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useChronoStore } from './useChronoStore';
import {
  computeShadow,
  destinationPoint,
  getSolarEvents,
  getSolarPosition,
} from './solar';

const SOURCE_ID = 'chrono-overlay';
/** Length of the azimuth guide lines on screen. */
const GUIDE_PIXELS = 140;
const EQUATOR_METERS_PER_PIXEL_Z0 = 78_271.5;

const COLORS = {
  shadow: '#f8fafc',
  sun: '#facc15',
  sunrise: '#fb923c',
  sunset: '#f472b6',
};

/** Builds the GeoJSON for the target point, shadow and solar azimuth guides. */
export function buildOverlay(
  target: { lon: number; lat: number },
  timeMs: number,
  heightMeters: number,
  guideMeters: number,
): FeatureCollection {
  const { lon, lat } = target;
  const line = (kind: keyof typeof COLORS, bearing: number, meters: number): Feature => ({
    type: 'Feature',
    properties: { kind, color: COLORS[kind] },
    geometry: {
      type: 'LineString',
      coordinates: [[lon, lat], destinationPoint(lon, lat, bearing, meters)],
    },
  });

  const sun = getSolarPosition(new Date(timeMs), lat, lon);
  const events = getSolarEvents(new Date(timeMs).toISOString().slice(0, 10), lat, lon);
  const features: Feature[] = [
    {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [lon, lat] },
    },
  ];
  for (const kind of ['sunrise', 'sunset'] as const) {
    const at = events[kind];
    if (at) {
      features.push(line(kind, getSolarPosition(at, lat, lon).azimuthDeg, guideMeters));
    }
  }
  if (sun.altitudeDeg > 0) features.push(line('sun', sun.azimuthDeg, guideMeters));
  const shadow = computeShadow(heightMeters, sun);
  if (shadow) features.push(line('shadow', shadow.bearingDeg, shadow.lengthMeters));
  return { type: 'FeatureCollection', features };
}

/**
 * Draws the chronolocation overlay on a map whose style is loaded and lets the
 * user pick the target by clicking.
 */
export function attachShadowOverlay(map: maplibregl.Map): {
  /** Moves the overlay above layers added after it. */
  raise: () => void;
  dispose: () => void;
} {
  const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };

  const isActive = () => useWorkbenchStore.getState().activeMode === 'chronolocation';

  /** Sources and layers are created on first use, above the telemetry layers. */
  const ensureLayers = () => {
    if (!map.getSource(SOURCE_ID))
      map.addSource(SOURCE_ID, { type: 'geojson', data: empty });
    if (!map.getLayer('chrono-lines')) {
      map.addLayer({
        id: 'chrono-lines',
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['match', ['get', 'kind'], 'shadow', 5, 2],
        },
      });
      map.addLayer({
        id: 'chrono-target',
        type: 'circle',
        source: SOURCE_ID,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 6,
          'circle-color': '#38bdf8',
          'circle-stroke-color': '#f8fafc',
          'circle-stroke-width': 2,
        },
      });
    }
  };

  const render = () => {
    if (isActive()) ensureLayers();
    const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    if (!isActive()) {
      source.setData(empty);
      return;
    }
    const { cameraPose } = useWorkbenchStore.getState();
    const chrono = useChronoStore.getState();
    const target = chrono.target ?? { lon: cameraPose.lon, lat: cameraPose.lat };
    const metersPerPixel =
      (EQUATOR_METERS_PER_PIXEL_Z0 * Math.cos((target.lat * Math.PI) / 180)) /
      2 ** map.getZoom();
    source.setData(
      buildOverlay(
        target,
        chrono.timeMs,
        chrono.objectHeightMeters,
        metersPerPixel * GUIDE_PIXELS,
      ),
    );
  };

  const onClick = (e: maplibregl.MapMouseEvent) => {
    if (!isActive()) return;
    const point = e.lngLat.wrap();
    useChronoStore.getState().setTarget({ lon: point.lng, lat: point.lat });
  };

  map.on('click', onClick);
  const unsubChrono = useChronoStore.subscribe(render);
  const unsubWorkbench = useWorkbenchStore.subscribe((state, prev) => {
    if (state.activeMode !== prev.activeMode) render();
    else if (state.cameraPose !== prev.cameraPose && isActive()) render();
  });
  render();

  return {
    raise: () => {
      for (const id of ['chrono-lines', 'chrono-target']) {
        if (map.getLayer(id)) map.moveLayer(id);
      }
    },
    dispose: () => {
      map.off('click', onClick);
      unsubChrono();
      unsubWorkbench();
    },
  };
}
