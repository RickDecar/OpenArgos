import { create } from 'zustand';
import type {
  EntityCollection,
  FilterValues,
  GeoEntityFeature,
  TrailPoint,
  LayerDescriptor,
  ProviderHealth,
} from '@openargos/shared';

/** Active workbench tool mode. */
export type WorkbenchMode = 'globe' | 'chronolocation' | 'wayback';

/** Live WebSocket connection status. */
export type WsConnectionStatus = 'connecting' | 'connected' | 'disconnected';

/** MapLibre viewport projection mode. */
export type MapProjectionMode = 'globe' | 'mercator';

/** Synchronized geographic camera state shared across workbench modes. */
export interface CameraPose {
  lon: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

/** One-shot programmatic camera flight target. */
export interface FlyToRequest extends Partial<CameraPose> {
  lon: number;
  lat: number;
  nonce: number;
}

/** Reference to the currently inspected entity. */
export interface SelectedEntityRef {
  layerId: string;
  entityId: string;
}

/** Global Zustand state contract for OpenArgos. */
export interface WorkbenchState {
  activeMode: WorkbenchMode;
  wsStatus: WsConnectionStatus;
  demoMode: boolean;
  lastError: string | null;
  projection: MapProjectionMode;
  buildings3dEnabled: boolean;
  terrain3dEnabled: boolean;
  clusteringEnabled: boolean;
  layerPanelOpen: boolean;
  searchOpen: boolean;
  shortcutsHelpOpen: boolean;
  cameraModalEntity: GeoEntityFeature | null;

  layers: LayerDescriptor[];
  enabledLayers: Record<string, boolean>;
  layerFilters: Record<string, FilterValues>;
  layerData: Record<string, EntityCollection>;
  selectedRef: SelectedEntityRef | null;
  /** Track fetched on demand for layers whose snapshots do not carry one. */
  selectedTrail: (SelectedEntityRef & { points: TrailPoint[] }) | null;

  cameraPose: CameraPose;
  flyToRequest: FlyToRequest | null;

  setActiveMode: (mode: WorkbenchMode) => void;
  setWsStatus: (status: WsConnectionStatus) => void;
  setLastError: (error: string | null) => void;
  setCatalog: (layers: LayerDescriptor[], demoMode: boolean) => void;
  toggleLayer: (layerId: string) => void;
  setLayerFilter: (
    layerId: string,
    filterId: string,
    value: string | number | boolean,
  ) => void;
  resetLayerFilters: (layerId: string) => void;
  setLayerSnapshot: (layerId: string, data: EntityCollection) => void;
  upsertLayerFeatures: (layerId: string, features: GeoEntityFeature[]) => void;
  removeLayerEntities: (layerId: string, entityIds: string[]) => void;
  updateLayerHealth: (layerId: string, health: ProviderHealth) => void;
  selectEntity: (ref: SelectedEntityRef | null) => void;
  setCameraPose: (pose: CameraPose) => void;
  requestFlyTo: (target: Omit<FlyToRequest, 'nonce'>) => void;
  setProjection: (projection: MapProjectionMode) => void;
  setBuildings3dEnabled: (enabled: boolean) => void;
  setTerrain3dEnabled: (enabled: boolean) => void;
  setClusteringEnabled: (enabled: boolean) => void;
  setLayerPanelOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setShortcutsHelpOpen: (open: boolean) => void;
  openCameraModal: (entity: GeoEntityFeature | null) => void;
}

/** Track of an entity: from its snapshot, or the one fetched for the selection. */
export function trailOf(
  selectedTrail: WorkbenchState['selectedTrail'],
  feature: GeoEntityFeature,
): TrailPoint[] | undefined {
  if (feature.properties.trail) return feature.properties.trail;
  return selectedTrail?.entityId === feature.properties.id &&
    selectedTrail.layerId === feature.properties.providerId
    ? selectedTrail.points
    : undefined;
}

/** Global workbench Zustand store (layers populated dynamically from server catalog). */
export const useWorkbenchStore = create<WorkbenchState>((set) => ({
  activeMode: 'globe',
  wsStatus: 'connecting',
  demoMode: true,
  lastError: null,
  projection: 'globe',
  buildings3dEnabled: true,
  terrain3dEnabled: false,
  clusteringEnabled: true,
  layerPanelOpen: true,
  searchOpen: false,
  shortcutsHelpOpen: false,
  cameraModalEntity: null,

  layers: [],
  enabledLayers: {},
  layerFilters: {},
  layerData: {},
  selectedRef: null,
  selectedTrail: null,

  cameraPose: {
    lon: 2.5,
    lat: 43.2,
    zoom: 4.1,
    pitch: 24,
    bearing: 0,
  },
  flyToRequest: null,

  setActiveMode: (activeMode) => set({ activeMode }),
  setWsStatus: (wsStatus) => set({ wsStatus }),
  setLastError: (lastError) => set({ lastError }),

  setCatalog: (layers, demoMode) =>
    set((state) => {
      const nextEnabled = { ...state.enabledLayers };
      for (const layer of layers) {
        if (nextEnabled[layer.id] === undefined) {
          nextEnabled[layer.id] = true;
        }
      }
      const effectiveDemo =
        demoMode || layers.some((layer) => layer.health.status === 'demo');
      return { layers, demoMode: effectiveDemo, enabledLayers: nextEnabled };
    }),

  toggleLayer: (layerId) =>
    set((state) => ({
      enabledLayers: {
        ...state.enabledLayers,
        [layerId]: !(state.enabledLayers[layerId] ?? true),
      },
    })),

  setLayerFilter: (layerId, filterId, value) =>
    set((state) => ({
      layerFilters: {
        ...state.layerFilters,
        [layerId]: {
          ...(state.layerFilters[layerId] ?? {}),
          [filterId]: value,
        },
      },
    })),

  resetLayerFilters: (layerId) =>
    set((state) => ({
      layerFilters: {
        ...state.layerFilters,
        [layerId]: {},
      },
    })),

  setLayerSnapshot: (layerId, data) =>
    set((state) => ({
      layerData: {
        ...state.layerData,
        [layerId]: data,
      },
    })),

  upsertLayerFeatures: (layerId, incoming) =>
    set((state) => {
      const existing = state.layerData[layerId]?.features ?? [];
      const byId = new Map(existing.map((f) => [f.properties.id, f]));
      for (const feat of incoming) {
        byId.set(feat.properties.id, feat);
      }
      return {
        layerData: {
          ...state.layerData,
          [layerId]: {
            type: 'FeatureCollection',
            features: Array.from(byId.values()),
          },
        },
      };
    }),

  removeLayerEntities: (layerId, entityIds) =>
    set((state) => {
      const existing = state.layerData[layerId];
      if (!existing) return state;
      const toRemove = new Set(entityIds);
      return {
        layerData: {
          ...state.layerData,
          [layerId]: {
            type: 'FeatureCollection',
            features: existing.features.filter((f) => !toRemove.has(f.properties.id)),
          },
        },
      };
    }),

  updateLayerHealth: (layerId, health) =>
    set((state) => {
      const nextLayers = state.layers.map((layer) =>
        layer.id === layerId ? { ...layer, health } : layer,
      );
      return {
        layers: nextLayers,
        demoMode:
          state.demoMode || nextLayers.some((layer) => layer.health.status === 'demo'),
      };
    }),

  selectEntity: (selectedRef) =>
    set((state) => ({
      selectedRef,
      // A fetched track belongs to one selection and goes stale without it.
      ...(selectedRef?.entityId === state.selectedRef?.entityId &&
      selectedRef?.layerId === state.selectedRef?.layerId
        ? {}
        : { selectedTrail: null }),
    })),
  setCameraPose: (cameraPose) => set({ cameraPose }),
  requestFlyTo: (target) =>
    set((state) => ({
      flyToRequest: {
        ...target,
        nonce: Date.now() + Math.random(),
      },
      // The globe cannot report its pose while hidden behind the comparator.
      ...(state.activeMode === 'wayback'
        ? { cameraPose: { ...state.cameraPose, ...target } }
        : {}),
    })),
  setProjection: (projection) => set({ projection }),
  setBuildings3dEnabled: (buildings3dEnabled) => set({ buildings3dEnabled }),
  setTerrain3dEnabled: (terrain3dEnabled) => set({ terrain3dEnabled }),
  setClusteringEnabled: (clusteringEnabled) => set({ clusteringEnabled }),
  setLayerPanelOpen: (layerPanelOpen) => set({ layerPanelOpen }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  setShortcutsHelpOpen: (shortcutsHelpOpen) => set({ shortcutsHelpOpen }),
  openCameraModal: (cameraModalEntity) => set({ cameraModalEntity }),
}));
