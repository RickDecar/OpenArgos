import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import {
  unwrapLongitudes,
  type GeoEntityFeature,
  type LayerDescriptor,
} from '@openargos/shared';
import { trailOf, useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { useTimelineStore } from '../timeline/useTimelineStore';
import { useWorkspaceStore } from '../workspace/useWorkspaceStore';
import { resolveVisibleLayerFeatures } from '../timeline/timelineProjector';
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
const SELECTION_SYMBOL_LAYER_ID = 'selected-entity-symbol';
const BASEMAP_SOURCE_ID = 'openmaptiles';
const TERRAIN_SOURCE_ID = 'terrain-dem';
const TERRAIN_TILES_URL =
  'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png';
const TERRAIN_SOURCE_ATTRIBUTION =
  '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener noreferrer">Terrain: Mapzen / AWS Open Data (ArcticDEM, EU-DEM, USGS, ETOPO1, Geoscience Australia, Austria, Canada, INEGI, LINZ, Kartverket, UK EA)</a>';
const CLUSTER_MAX_ZOOM = 9;
const CLUSTER_RADIUS_PX = 42;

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
    let importedOverlay: OverlayHandle | null = null;
    let importedOverlayLoading = false;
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

    const ensureImportedOverlay = () => {
      if (disposed || importedOverlay || importedOverlayLoading) return;
      if (
        !styleLoadedRef.current ||
        useWorkspaceStore.getState().importedLayers.length === 0
      ) {
        return;
      }
      importedOverlayLoading = true;
      void import('../workspace/importedOverlay')
        .then(({ attachImportedOverlay }) => {
          importedOverlayLoading = false;
          if (disposed) return;
          importedOverlay ??= attachImportedOverlay(map);
          if (layersReadyRef.current) importedOverlay.raise();
        })
        .catch((err: unknown) => {
          importedOverlayLoading = false;
          console.warn('[OpenArgos] Could not load imported layers overlay', err);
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

    const layerDisposers = new Map<string, () => void>();
    const layerClusterState = new Map<string, boolean>();

    const teardownDynamicLayer = (layerId: string) => {
      layerDisposers.get(layerId)?.();
      layerDisposers.delete(layerId);
      for (const id of [
        `${layerId}-lines`,
        `${layerId}-symbols`,
        `${layerId}-cluster-count`,
        `${layerId}-clusters`,
      ]) {
        if (map.getLayer(id)) map.removeLayer(id);
      }
      if (map.getSource(layerId)) map.removeSource(layerId);
      registeredLayerIdsRef.current.delete(layerId);
      layerClusterState.delete(layerId);
    };

    const ensureDynamicLayer = (
      layer: LayerDescriptor,
      clusteringEnabled: boolean,
      hasLines = false,
    ) => {
      const clustered = Boolean(layer.styleHint.clusterable && clusteringEnabled);
      const lineLayerId = `${layer.id}-lines`;
      const beforeId = map.getLayer(SELECTION_SYMBOL_LAYER_ID)
        ? SELECTION_SYMBOL_LAYER_ID
        : map.getLayer(SELECTION_HALO_LAYER_ID)
          ? SELECTION_HALO_LAYER_ID
          : undefined;

      if (registeredLayerIdsRef.current.has(layer.id)) {
        if (layerClusterState.get(layer.id) === clustered) {
          if (hasLines && !clustered && !map.getLayer(lineLayerId)) {
            teardownDynamicLayer(layer.id);
          } else {
            return;
          }
        } else {
          teardownDynamicLayer(layer.id);
        }
      }
      if (!map.getSource(layer.id)) {
        map.addSource(layer.id, {
          type: 'geojson',
          data: EMPTY_FC,
          ...(clustered
            ? {
                cluster: true,
                clusterMaxZoom: CLUSTER_MAX_ZOOM,
                clusterRadius: CLUSTER_RADIUS_PX,
              }
            : {}),
        });
      }

      const cleanupCallbacks: Array<() => void> = [];

      if (clustered) {
        const clusterLayerId = `${layer.id}-clusters`;
        const countLayerId = `${layer.id}-cluster-count`;
        if (!map.getLayer(clusterLayerId)) {
          map.addLayer(
            {
              id: clusterLayerId,
              type: 'circle',
              source: layer.id,
              filter: ['has', 'point_count'],
              paint: {
                'circle-color': layer.styleHint.color,
                'circle-opacity': 0.85,
                'circle-stroke-color': '#020617',
                'circle-stroke-width': 2,
                'circle-radius': ['step', ['get', 'point_count'], 13, 10, 17, 50, 22],
              },
            },
            beforeId,
          );

          const onClusterClick = (e: maplibregl.MapLayerMouseEvent) => {
            if (useWorkbenchStore.getState().activeMode !== 'globe') return;
            if (isToolActive()) return;
            const hit = e.features?.[0];
            const clusterId = hit?.properties?.cluster_id;
            if (typeof clusterId !== 'number' || hit?.geometry.type !== 'Point') return;
            const src = map.getSource(layer.id) as maplibregl.GeoJSONSource | undefined;
            if (!src || typeof src.getClusterExpansionZoom !== 'function') return;
            const coords = hit.geometry.coordinates as [number, number];
            void src
              .getClusterExpansionZoom(clusterId)
              .then((zoom) => {
                if (disposed) return;
                map.easeTo({
                  center: coords,
                  zoom: Math.min(zoom + 0.5, 16),
                  duration: 500,
                });
              })
              .catch(() => {});
          };
          const onClusterEnter = () => {
            if (isToolActive()) return;
            map.getCanvas().style.cursor = 'pointer';
          };
          const onClusterLeave = () => {
            if (isToolActive()) return;
            map.getCanvas().style.cursor = '';
          };
          map.on('click', clusterLayerId, onClusterClick);
          map.on('mouseenter', clusterLayerId, onClusterEnter);
          map.on('mouseleave', clusterLayerId, onClusterLeave);
          cleanupCallbacks.push(() => {
            map.off('click', clusterLayerId, onClusterClick);
            map.off('mouseenter', clusterLayerId, onClusterEnter);
            map.off('mouseleave', clusterLayerId, onClusterLeave);
          });
        }
        if (!map.getLayer(countLayerId)) {
          map.addLayer(
            {
              id: countLayerId,
              type: 'symbol',
              source: layer.id,
              filter: ['has', 'point_count'],
              layout: {
                'text-field': ['get', 'point_count_abbreviated'],
                'text-font': ['Noto Sans Regular'],
                'text-size': 11,
                'text-allow-overlap': true,
              },
              paint: {
                'text-color': '#020617',
              },
            },
            beforeId,
          );
        }
      }

      if (hasLines && !clustered && !map.getLayer(lineLayerId)) {
        map.addLayer(
          {
            id: lineLayerId,
            type: 'line',
            source: layer.id,
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: {
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': layer.styleHint.color,
              'line-width': ['interpolate', ['linear'], ['zoom'], 2, 1.8, 8, 3.2],
              'line-opacity': 0.82,
            },
          },
          beforeId,
        );
        const onLineClick = (e: maplibregl.MapLayerMouseEvent) => {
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
        };
        const onLineEnter = () => {
          if (isToolActive()) return;
          map.getCanvas().style.cursor = 'pointer';
        };
        const onLineLeave = () => {
          if (isToolActive()) return;
          map.getCanvas().style.cursor = '';
        };
        map.on('click', lineLayerId, onLineClick);
        map.on('mouseenter', lineLayerId, onLineEnter);
        map.on('mouseleave', lineLayerId, onLineLeave);
        cleanupCallbacks.push(() => {
          map.off('click', lineLayerId, onLineClick);
          map.off('mouseenter', lineLayerId, onLineEnter);
          map.off('mouseleave', lineLayerId, onLineLeave);
        });
      }

      const symbolLayerId = `${layer.id}-symbols`;
      if (!map.getLayer(symbolLayerId)) {
        const iconName = `icon-${layer.styleHint.icon}`;

        map.addLayer(
          {
            id: symbolLayerId,
            type: 'symbol',
            source: layer.id,
            filter: clustered
              ? ['all', ['==', ['geometry-type'], 'Point'], ['!', ['has', 'point_count']]]
              : ['==', ['geometry-type'], 'Point'],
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

        const onSymbolClick = (e: maplibregl.MapLayerMouseEvent) => {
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
        };
        const onSymbolEnter = () => {
          if (isToolActive()) return;
          map.getCanvas().style.cursor = 'pointer';
        };
        const onSymbolLeave = () => {
          if (isToolActive()) return;
          map.getCanvas().style.cursor = '';
        };

        map.on('click', symbolLayerId, onSymbolClick);
        map.on('mouseenter', symbolLayerId, onSymbolEnter);
        map.on('mouseleave', symbolLayerId, onSymbolLeave);
        cleanupCallbacks.push(() => {
          map.off('click', symbolLayerId, onSymbolClick);
          map.off('mouseenter', symbolLayerId, onSymbolEnter);
          map.off('mouseleave', symbolLayerId, onSymbolLeave);
        });
      }

      layerDisposers.set(layer.id, () => {
        for (const fn of cleanupCallbacks) fn();
      });
      layerClusterState.set(layer.id, clustered);
      registeredLayerIdsRef.current.add(layer.id);
    };

    const syncSources = () => {
      // Never create symbol layers before tactical icons & selection anchor layers are ready
      if (!layersReadyRef.current || disposed) return;
      const state = useWorkbenchStore.getState();
      const sel = state.selectedRef;

      // Filter and temporally project every enabled layer first so clusters and selection stay coherent
      const timeline = useTimelineStore.getState();
      const nowMs = Date.now();
      const filteredByLayer = new Map<string, GeoEntityFeature[]>();
      for (const layer of state.layers) {
        const isEnabled = state.enabledLayers[layer.id] !== false;
        const collection = state.layerData[layer.id];
        const visible =
          !isEnabled || (!collection && timeline.mode !== 'playback')
            ? []
            : resolveVisibleLayerFeatures(
                layer,
                collection?.features ?? [],
                state.layerFilters[layer.id],
                timeline,
                nowMs,
              );
        const hasLines = visible.some(
          (f) =>
            f.geometry.type === 'LineString' || f.geometry.type === 'MultiLineString',
        );
        ensureDynamicLayer(layer, state.clusteringEnabled, hasLines);
        filteredByLayer.set(layer.id, visible);
      }

      const selectedFeature = sel
        ? filteredByLayer.get(sel.layerId)?.find((f) => f.properties.id === sel.entityId)
        : undefined;
      const selectedLayerClustered = Boolean(
        selectedFeature && layerClusterState.get(selectedFeature.properties.providerId),
      );

      for (const layer of state.layers) {
        const source = map.getSource(layer.id) as maplibregl.GeoJSONSource | undefined;
        if (!source) continue;
        const filtered = filteredByLayer.get(layer.id) ?? [];
        // When a clustered layer holds the selected entity, promote that entity out of the
        // cluster source into `selected-entity-symbol` so the halo never floats over an
        // iconless cluster when zooming out, and cluster counts match the remaining points.
        const featuresForSource =
          selectedLayerClustered && selectedFeature?.properties.providerId === layer.id
            ? filtered.filter((f) => f.properties.id !== selectedFeature.properties.id)
            : filtered;
        source.setData(
          featuresForSource.length > 0
            ? { type: 'FeatureCollection', features: featuresForSource }
            : EMPTY_FC,
        );
      }

      // Selected entity track, unclustered symbol pin (when clustered), & halo highlight
      const trailSource = map.getSource('selected-trail') as
        maplibregl.GeoJSONSource | undefined;
      const haloSource = map.getSource('selected-halo') as
        maplibregl.GeoJSONSource | undefined;
      if (!trailSource || !haloSource) return;

      if (selectedFeature) {
        const descriptor = state.layers.find(
          (l) => l.id === selectedFeature.properties.providerId,
        );
        const color = descriptor?.styleHint.color ?? '#38bdf8';
        const iconName = `icon-${descriptor?.styleHint.icon ?? 'hazard'}`;
        const rotate = descriptor?.styleHint.rotateByHeading
          ? (selectedFeature.properties.headingDeg ?? 0)
          : 0;

        if (
          selectedFeature.geometry.type === 'LineString' ||
          selectedFeature.geometry.type === 'MultiLineString'
        ) {
          haloSource.setData(EMPTY_FC);
          trailSource.setData({
            type: 'FeatureCollection',
            features: [
              {
                ...selectedFeature,
                properties: { ...selectedFeature.properties, color },
              },
            ],
          });
        } else {
          haloSource.setData({
            type: 'FeatureCollection',
            features: [
              {
                ...selectedFeature,
                properties: {
                  ...selectedFeature.properties,
                  _showPin: selectedLayerClustered,
                  _icon: iconName,
                  _rotate: rotate,
                  _color: color,
                },
              },
            ],
          });

          const trail = trailOf(state.selectedTrail, selectedFeature);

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

    const applyTerrain = (enabled: boolean) => {
      const apply = () => {
        if (disposed || typeof map.setTerrain !== 'function') return;
        if (enabled) {
          if (!map.getSource(TERRAIN_SOURCE_ID)) {
            map.addSource(TERRAIN_SOURCE_ID, {
              type: 'raster-dem',
              tiles: [TERRAIN_TILES_URL],
              encoding: 'terrarium',
              tileSize: 256,
              maxzoom: 15,
              attribution: TERRAIN_SOURCE_ATTRIBUTION,
            });
          }
          map.setTerrain({ source: TERRAIN_SOURCE_ID, exaggeration: 1.5 });
        } else {
          map.setTerrain(null);
          if (map.getSource(TERRAIN_SOURCE_ID)) {
            map.removeSource(TERRAIN_SOURCE_ID);
          }
        }
      };
      if (!styleLoadedRef.current) {
        map.once('style.load', apply);
        return;
      }
      apply();
    };

    let iconsInitStarted = false;
    const initIconsAndLayers = async () => {
      if (iconsInitStarted || disposed) return;
      iconsInitStarted = true;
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

      if (!map.getLayer(SELECTION_SYMBOL_LAYER_ID)) {
        map.addLayer({
          id: SELECTION_SYMBOL_LAYER_ID,
          type: 'symbol',
          source: 'selected-halo',
          filter: ['==', ['get', '_showPin'], true],
          layout: {
            'icon-image': ['get', '_icon'],
            'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.72, 8, 1.0, 14, 1.15],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'icon-rotate': ['coalesce', ['get', '_rotate'], 0],
            'icon-rotation-alignment': 'map',
            'text-field': ['step', ['zoom'], '', 5.2, ['get', 'label']],
            'text-font': ['Noto Sans Regular'],
            'text-size': 10,
            'text-offset': [0, 1.6],
            'text-anchor': 'top',
            'text-optional': true,
          },
          paint: {
            'text-color': ['coalesce', ['get', '_color'], '#38bdf8'],
            'text-halo-color': '#020617',
            'text-halo-width': 1.2,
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
      importedOverlay?.raise();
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
      if (state.terrain3dEnabled && state.activeMode === 'globe') {
        applyTerrain(true);
      }
      // Attach tactical icons, telemetry layers, and overlays on style.load without
      // stalling behind remote basemap tiles (offline-first & fast globe boot).
      void initIconsAndLayers();
      ensureShadowOverlay();
      ensureMeasureOverlay();
      ensureAnnotationOverlay();
      ensureImportedOverlay();
    });

    map.on('load', () => {
      void initIconsAndLayers();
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
      const inPlayback = useTimelineStore.getState().mode === 'playback';
      const liveDataOnlyChanged =
        state.layerData !== prev.layerData &&
        state.activeMode === prev.activeMode &&
        state.layers === prev.layers &&
        state.enabledLayers === prev.enabledLayers &&
        state.layerFilters === prev.layerFilters &&
        state.selectedRef === prev.selectedRef &&
        state.selectedTrail === prev.selectedTrail &&
        state.clusteringEnabled === prev.clusteringEnabled;

      // The globe is hidden behind the comparator; during paused playback, live WS ticks
      // continue recording into historyBuffer without repainting the frozen past view.
      if (
        state.activeMode !== 'wayback' &&
        !(inPlayback && liveDataOnlyChanged) &&
        (prev.activeMode === 'wayback' ||
          state.layers !== prev.layers ||
          state.layerData !== prev.layerData ||
          state.enabledLayers !== prev.enabledLayers ||
          state.layerFilters !== prev.layerFilters ||
          state.selectedRef !== prev.selectedRef ||
          state.selectedTrail !== prev.selectedTrail ||
          state.clusteringEnabled !== prev.clusteringEnabled)
      ) {
        syncSources();
        if (state.clusteringEnabled !== prev.clusteringEnabled) {
          shadowOverlay?.raise();
          annotationOverlay?.raise();
          measureOverlay?.raise();
          importedOverlay?.raise();
        }
      }

      if (state.selectedRef && state.selectedRef !== prev.selectedRef) {
        useWorkspaceStore.getState().selectImportedFeature(null);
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

      const nextTerrain = state.terrain3dEnabled && state.activeMode === 'globe';
      const prevTerrain = prev.terrain3dEnabled && prev.activeMode === 'globe';
      if (nextTerrain !== prevTerrain) {
        applyTerrain(nextTerrain);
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

    const unsubWorkspace = useWorkspaceStore.subscribe(ensureImportedOverlay);

    const unsubTimeline = useTimelineStore.subscribe((state, prev) => {
      if (
        useWorkbenchStore.getState().activeMode !== 'wayback' &&
        (state.open !== prev.open ||
          state.mode !== prev.mode ||
          state.window !== prev.window ||
          state.cursorMs !== prev.cursorMs)
      ) {
        syncSources();
      }
    });

    const registeredSet = registeredLayerIdsRef.current;

    return () => {
      disposed = true;
      unsubStore();
      unsubMeasure();
      measureOverlay?.dispose();
      unsubAnnotations();
      annotationOverlay?.dispose();
      unsubWorkspace();
      importedOverlay?.dispose();
      unsubTimeline();
      basemapReadiness.dispose();
      shadowOverlay?.dispose();
      for (const dispose of layerDisposers.values()) dispose();
      layerDisposers.clear();
      layerClusterState.clear();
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
