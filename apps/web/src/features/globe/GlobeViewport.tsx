import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import {
  applyLayerFilters,
  unwrapLongitudes,
  type LayerDescriptor,
} from '@openargos/shared';
import { trailOf, useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { createTacticalDarkStyle } from './tacticalStyle';
import { registerTacticalIcons } from './mapIcons';
import { attachBasemapReadiness } from './tileReadiness';

type OverlayHandle = {
  raise: () => void;
  dispose: () => void;
};

const EMPTY_FC: FeatureCollection<Geometry, GeoJsonProperties> = {
  type: 'FeatureCollection',
  features: [],
};

const POSE_THROTTLE_MS = 120;
const SELECTION_HALO_LAYER_ID = 'selected-halo-ring';
const BASEMAP_SOURCE_ID = 'openmaptiles';

/**
 * Interactive MapLibre GL JS v5 3D Globe viewport.
 * Dynamically creates WebGL sources/layers from `LayerDescriptor` metadata (zero hardcoded layer IDs),
 * guarantees icons are registered before dynamic symbol layers are added (deterministic z-order via
 * `beforeId`), and syncs telemetry updates via `useWorkbenchStore.subscribe` outside React's render cycle.
 */
export function GlobeViewport() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleLoadedRef = useRef(false);
  const layersReadyRef = useRef(false);
  const registeredLayerIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!containerRef.current) return;

    let disposed = false;
    let shadowOverlay: OverlayHandle | null = null;
    let shadowOverlayLoading = false;
    let measureOverlay: OverlayHandle | null = null;
    let measureOverlayLoading = false;
    let annotationOverlay: OverlayHandle | null = null;
    let annotationOverlayLoading = false;
    const viewportEl = containerRef.current.parentElement;
    const initialState = useWorkbenchStore.getState();
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: createTacticalDarkStyle(),
      center: [initialState.cameraPose.lon, initialState.cameraPose.lat],
      zoom: initialState.cameraPose.zoom,
      pitch: initialState.cameraPose.pitch,
      bearing: initialState.cameraPose.bearing,
      maxPitch: 75,
      attributionControl: { compact: true },
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });

    const ensureShadowOverlay = () => {
      if (disposed || shadowOverlay || shadowOverlayLoading || !styleLoadedRef.current) {
        return;
      }
      if (useWorkbenchStore.getState().activeMode !== 'chronolocation') return;
      shadowOverlayLoading = true;
      void import('../chronolocation/shadowOverlay')
        .then(({ attachShadowOverlay }) => {
          shadowOverlayLoading = false;
          if (disposed) return;
          shadowOverlay ??= attachShadowOverlay(map);
          if (layersReadyRef.current) {
            shadowOverlay.raise();
          }
        })
        .catch(() => {
          shadowOverlayLoading = false;
        });
    };

    const ensureMeasureOverlay = () => {
      if (disposed || measureOverlay || measureOverlayLoading) return;
      if (!styleLoadedRef.current || !useMeasureStore.getState().active) return;
      measureOverlayLoading = true;
      void import('../measure/measureOverlay')
        .then(({ attachMeasureOverlay }) => {
          measureOverlayLoading = false;
          if (disposed) return;
          measureOverlay ??= attachMeasureOverlay(map);
          if (layersReadyRef.current) {
            measureOverlay.raise();
          }
        })
        .catch((err: unknown) => {
          measureOverlayLoading = false;
          console.warn('[OpenArgos] Could not load the ruler overlay', err);
        });
    };

    const ensureAnnotationOverlay = () => {
      if (disposed || annotationOverlay || annotationOverlayLoading) return;
      const { annotations, draft } = useAnnotationStore.getState();
      if (!styleLoadedRef.current || (annotations.length === 0 && !draft)) return;
      annotationOverlayLoading = true;
      void import('../annotations/annotationOverlay')
        .then(({ attachAnnotationOverlay }) => {
          annotationOverlayLoading = false;
          if (disposed) return;
          annotationOverlay ??= attachAnnotationOverlay(map);
          if (layersReadyRef.current) annotationOverlay.raise();
        })
        .catch((err: unknown) => {
          annotationOverlayLoading = false;
          console.warn('[OpenArgos] Could not load the annotation overlay', err);
        });
    };

    /** While a map tool is collecting clicks, entities ignore the pointer. */
    const isToolActive = () =>
      useMeasureStore.getState().active || useAnnotationStore.getState().draft !== null;

    mapRef.current = map;
    map.addControl(
      new maplibregl.NavigationControl({ visualizePitch: true }),
      'bottom-right',
    );

    const ensureDynamicLayer = (layer: LayerDescriptor) => {
      if (registeredLayerIdsRef.current.has(layer.id)) return;
      if (!map.getSource(layer.id)) {
        map.addSource(layer.id, { type: 'geojson', data: EMPTY_FC });
      }

      const symbolLayerId = `${layer.id}-symbols`;
      if (!map.getLayer(symbolLayerId)) {
        const iconName = `icon-${layer.styleHint.icon}`;
        const beforeId = map.getLayer(SELECTION_HALO_LAYER_ID)
          ? SELECTION_HALO_LAYER_ID
          : undefined;

        map.addLayer(
          {
            id: symbolLayerId,
            type: 'symbol',
            source: layer.id,
            layout: {
              'icon-image': iconName,
              'icon-size': [
                'interpolate',
                ['linear'],
                ['zoom'],
                2,
                0.72,
                8,
                1.0,
                14,
                1.15,
              ],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              ...(layer.styleHint.rotateByHeading
                ? {
                    'icon-rotate': ['coalesce', ['get', 'headingDeg'], 0],
                    'icon-rotation-alignment': 'map',
                  }
                : {}),
              'text-field': ['step', ['zoom'], '', 5.2, ['get', 'label']],
              'text-font': ['Noto Sans Regular'],
              'text-size': 10,
              'text-offset': [0, 1.6],
              'text-anchor': 'top',
              'text-optional': true,
            },
            paint: {
              'text-color': layer.styleHint.color,
              'text-halo-color': '#020617',
              'text-halo-width': 1.2,
            },
          },
          beforeId,
        );

        map.on('click', symbolLayerId, (e) => {
          // In other modes a click has its own meaning (e.g. pinning the sun target).
          if (useWorkbenchStore.getState().activeMode !== 'globe') return;
          if (isToolActive()) return;
          const hit = e.features?.[0];
          const entityId = hit?.properties?.id;
          if (typeof entityId === 'string') {
            useWorkbenchStore.getState().selectEntity({
              layerId: layer.id,
              entityId,
            });
          }
        });

        map.on('mouseenter', symbolLayerId, () => {
          if (isToolActive()) return;
          map.getCanvas().style.cursor = 'pointer';
        });

        map.on('mouseleave', symbolLayerId, () => {
          if (isToolActive()) return;
          map.getCanvas().style.cursor = '';
        });
      }

      registeredLayerIdsRef.current.add(layer.id);
    };

    const syncSources = () => {
      // Never create symbol layers before tactical icons & selection anchor layers are ready
      if (!layersReadyRef.current || disposed) return;
      const state = useWorkbenchStore.getState();

      for (const layer of state.layers) {
        ensureDynamicLayer(layer);
        const source = map.getSource(layer.id) as maplibregl.GeoJSONSource | undefined;
        if (!source) continue;

        const isEnabled = state.enabledLayers[layer.id] !== false;
        const collection = state.layerData[layer.id];
        if (!isEnabled || !collection) {
          source.setData(EMPTY_FC);
          continue;
        }

        const filtered = applyLayerFilters(
          collection.features,
          layer.filters,
          state.layerFilters[layer.id],
        );
        source.setData({
          type: 'FeatureCollection',
          features: filtered,
        });
      }

      // Selected entity track & halo highlight
      const trailSource = map.getSource('selected-trail') as
        maplibregl.GeoJSONSource | undefined;
      const haloSource = map.getSource('selected-halo') as
        maplibregl.GeoJSONSource | undefined;
      if (!trailSource || !haloSource) return;

      const sel = state.selectedRef;
      const selectedFeature = sel
        ? state.layerData[sel.layerId]?.features.find(
            (f) => f.properties.id === sel.entityId,
          )
        : undefined;

      if (
        selectedFeature &&
        state.enabledLayers[selectedFeature.properties.providerId] !== false
      ) {
        haloSource.setData({
          type: 'FeatureCollection',
          features: [selectedFeature],
        });

        const trail = trailOf(state.selectedTrail, selectedFeature);
        const descriptor = state.layers.find(
          (l) => l.id === selectedFeature.properties.providerId,
        );
        const color = descriptor?.styleHint.color ?? '#38bdf8';

        if (trail && trail.length >= 2) {
          trailSource.setData({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: {
                  type: 'LineString',
                  coordinates: unwrapLongitudes(trail),
                },
                properties: { color },
              },
            ],
          });
        } else {
          trailSource.setData(EMPTY_FC);
        }
      } else {
        trailSource.setData(EMPTY_FC);
        haloSource.setData(EMPTY_FC);
      }
    };

    const applyProjection = (projection: 'globe' | 'mercator') => {
      if (!styleLoadedRef.current) {
        map.once('style.load', () => map.setProjection({ type: projection }));
        return;
      }
      map.setProjection({ type: projection });
    };

    const applyBuildingsVisibility = (enabled: boolean) => {
      const toggle = () => {
        if (map.getLayer('buildings-3d')) {
          map.setLayoutProperty(
            'buildings-3d',
            'visibility',
            enabled ? 'visible' : 'none',
          );
        }
      };
      if (!styleLoadedRef.current) {
        map.once('style.load', toggle);
        return;
      }
      toggle();
    };

    map.on('style.load', () => {
      styleLoadedRef.current = true;
      const state = useWorkbenchStore.getState();
      map.setProjection({ type: state.projection });
      if (map.getLayer('buildings-3d')) {
        map.setLayoutProperty(
          'buildings-3d',
          'visibility',
          state.buildings3dEnabled ? 'visible' : 'none',
        );
      }
      // Lazy-attach on style.load (without waiting for remote tiles) when chronolocation is active.
      ensureShadowOverlay();
      ensureMeasureOverlay();
      ensureAnnotationOverlay();
    });

    map.on('load', async () => {
      await registerTacticalIcons(map);
      if (disposed) return;

      if (!map.getSource('selected-trail')) {
        map.addSource('selected-trail', { type: 'geojson', data: EMPTY_FC });
      }
      if (!map.getSource('selected-halo')) {
        map.addSource('selected-halo', { type: 'geojson', data: EMPTY_FC });
      }

      // Deterministic z-order: trail below dynamic symbols, halo ring strictly above symbols
      if (!map.getLayer('selected-trail-line')) {
        map.addLayer({
          id: 'selected-trail-line',
          type: 'line',
          source: 'selected-trail',
          paint: {
            'line-color': ['coalesce', ['get', 'color'], '#38bdf8'],
            'line-width': 2.5,
            'line-dasharray': [2, 1.5],
            'line-opacity': 0.9,
          },
        });
      }

      if (!map.getLayer(SELECTION_HALO_LAYER_ID)) {
        map.addLayer({
          id: SELECTION_HALO_LAYER_ID,
          type: 'circle',
          source: 'selected-halo',
          paint: {
            'circle-radius': 18,
            'circle-color': 'transparent',
            'circle-stroke-color': '#f8fafc',
            'circle-stroke-width': 2,
            'circle-stroke-opacity': 0.9,
          },
        });
      }

      styleLoadedRef.current = true;
      layersReadyRef.current = true;
      syncSources();
      shadowOverlay?.raise();
      annotationOverlay?.raise();
      measureOverlay?.raise();
    });

    // Throttled camera pose emission using wrapped longitude ([-180, 180])
    let lastPoseEmit = 0;
    const emitCameraPose = (force = false) => {
      // Behind the comparator the Wayback maps own the camera pose.
      if (useWorkbenchStore.getState().activeMode === 'wayback') return;
      const now = Date.now();
      if (!force && now - lastPoseEmit < POSE_THROTTLE_MS) return;
      lastPoseEmit = now;

      const wrapped = map.getCenter().wrap();
      useWorkbenchStore.getState().setCameraPose({
        lon: Number(wrapped.lng.toFixed(4)),
        lat: Number(wrapped.lat.toFixed(4)),
        zoom: Number(map.getZoom().toFixed(2)),
        pitch: Math.round(map.getPitch()),
        bearing: Math.round(map.getBearing()),
      });
    };

    const basemapReadiness = attachBasemapReadiness(map, BASEMAP_SOURCE_ID, viewportEl);

    map.on('move', () => emitCameraPose(false));
    map.on('moveend', () => emitCameraPose(true));

    // Subscribe directly to Zustand outside React render loop (zero full-tree re-renders)
    const unsubStore = useWorkbenchStore.subscribe((state, prev) => {
      // The globe is hidden behind the comparator: skip updates and catch up after.
      if (
        state.activeMode !== 'wayback' &&
        (prev.activeMode === 'wayback' ||
          state.layers !== prev.layers ||
          state.layerData !== prev.layerData ||
          state.enabledLayers !== prev.enabledLayers ||
          state.layerFilters !== prev.layerFilters ||
          state.selectedRef !== prev.selectedRef ||
          state.selectedTrail !== prev.selectedTrail)
      ) {
        syncSources();
      }

      if (state.activeMode === 'chronolocation' && prev.activeMode !== 'chronolocation') {
        ensureShadowOverlay();
      }

      if (state.projection !== prev.projection) {
        applyProjection(state.projection);
      }

      if (state.buildings3dEnabled !== prev.buildings3dEnabled) {
        applyBuildingsVisibility(state.buildings3dEnabled);
      }

      if (state.flyToRequest && state.flyToRequest !== prev.flyToRequest) {
        const req = state.flyToRequest;
        const hidden = state.activeMode === 'wayback';
        map[hidden ? 'jumpTo' : 'flyTo']({
          center: [req.lon, req.lat],
          zoom: req.zoom ?? Math.max(map.getZoom(), 9),
          pitch: req.pitch ?? map.getPitch(),
          bearing: req.bearing ?? map.getBearing(),
          duration: 1400,
          essential: true,
        });
      }
    });

    const unsubMeasure = useMeasureStore.subscribe(ensureMeasureOverlay);

    const unsubAnnotations = useAnnotationStore.subscribe(ensureAnnotationOverlay);

    const registeredSet = registeredLayerIdsRef.current;

    return () => {
      disposed = true;
      unsubStore();
      unsubMeasure();
      measureOverlay?.dispose();
      unsubAnnotations();
      annotationOverlay?.dispose();
      basemapReadiness.dispose();
      shadowOverlay?.dispose();
      styleLoadedRef.current = false;
      layersReadyRef.current = false;
      registeredSet.clear();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  return (
    <div
      className="relative h-full w-full"
      data-testid="globe-viewport"
      data-tiles-loaded="false"
    >
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}
