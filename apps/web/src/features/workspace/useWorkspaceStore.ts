import { create } from 'zustand';
import {
  MAX_ANNOTATIONS,
  MAX_IMPORTED_LAYERS,
  MAX_SAVED_SESSIONS,
  MAX_SESSION_IMPORT_BYTES,
  MAX_SESSION_NAME,
  MAX_TOTAL_IMPORTED_FEATURES,
  MAX_TOTAL_IMPORTED_VERTICES,
  importedLayerSchema,
  savedSessionSchema,
  sanitizePlainText,
  type ImportedLayer,
  type InvestigationBundle,
  type SavedSession,
  type WorkspaceSnapshot,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useChronoStore } from '../chronolocation/useChronoStore';
import { useWaybackStore } from '../wayback/useWaybackStore';
import { useTimelineStore } from '../timeline/useTimelineStore';

export const SESSIONS_STORAGE_KEY = 'openargos.sessions.v1';

export interface SelectedImportedFeatureRef {
  layerId: string;
  featureId: string;
}

export interface PendingWorkspaceRestore {
  kind: 'session' | 'bundle';
  label: string;
  workspace: WorkspaceSnapshot;
  importedLayers: ImportedLayer[];
  containsDemoData: boolean;
}

export type AddLayerResult = { ok: true } | { ok: false; error: string };
export type SaveSessionResult =
  | { ok: true; omittedImportedLayers: boolean }
  | {
      ok: false;
      reason: 'limit_reached' | 'storage_error' | 'validation_error';
      omittedImportedLayers: false;
    };
export type RestoreResult =
  | { status: 'applied'; droppedLayers: number; keptExistingRuler: boolean }
  | { status: 'confirm_required' }
  | { status: 'error'; error: string };

interface LoadedSessionsInfo {
  sessions: SavedSession[];
  corruptCount: number;
  rawInvalidEntries: unknown[];
}

/** Reads saved sessions from localStorage, reporting and preserving any invalid entries (m1). */
export function loadSavedSessionsDetailed(): LoadedSessionsInfo {
  try {
    const rawStr = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (rawStr === null) {
      return { sessions: [], corruptCount: 0, rawInvalidEntries: [] };
    }
    const raw: unknown = JSON.parse(rawStr);
    if (!Array.isArray(raw)) {
      return { sessions: [], corruptCount: 1, rawInvalidEntries: [] };
    }
    const sessions: SavedSession[] = [];
    const rawInvalidEntries: unknown[] = [];
    for (const item of raw) {
      const parsed = savedSessionSchema.safeParse(item);
      if (parsed.success && sessions.length < MAX_SAVED_SESSIONS) {
        sessions.push(parsed.data);
      } else if (!parsed.success) {
        rawInvalidEntries.push(item);
      }
    }
    return {
      sessions,
      corruptCount: rawInvalidEntries.length,
      rawInvalidEntries,
    };
  } catch (err) {
    console.warn('[OpenArgos] Could not read saved sessions', err);
    return { sessions: [], corruptCount: 1, rawInvalidEntries: [] };
  }
}

export function loadSavedSessions(): SavedSession[] {
  return loadSavedSessionsDetailed().sessions;
}

function persistSessions(
  sessions: SavedSession[],
  preservedInvalidEntries: readonly unknown[] = [],
): boolean {
  try {
    const payload =
      preservedInvalidEntries.length > 0
        ? [...sessions, ...preservedInvalidEntries]
        : sessions;
    localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn('[OpenArgos] Could not save sessions', err);
    return false;
  }
}

let seq = 0;
function nextSessionId(): string {
  seq += 1;
  return `ses-${Date.now().toString(36)}-${seq}`;
}

/** Captures the complete current workbench state into a validated WorkspaceSnapshot. */
export function captureCurrentWorkspaceSnapshot(): WorkspaceSnapshot {
  const wb = useWorkbenchStore.getState();
  const annotations = useAnnotationStore.getState().annotations;
  const measure = useMeasureStore.getState();
  const chrono = useChronoStore.getState();
  const wayback = useWaybackStore.getState();
  const timeline = useTimelineStore.getState();

  return {
    activeMode: wb.activeMode,
    cameraPose: { ...wb.cameraPose },
    projection: wb.projection,
    buildings3dEnabled: wb.buildings3dEnabled,
    terrain3dEnabled: wb.terrain3dEnabled,
    clusteringEnabled: wb.clusteringEnabled,
    enabledLayers: { ...wb.enabledLayers },
    layerFilters: Object.fromEntries(
      Object.entries(wb.layerFilters).map(([k, v]) => [k, { ...v }]),
    ),
    annotations: [...annotations],
    measurePoints: measure.active ? [...measure.points] : [],
    chrono: {
      target: chrono.target ? { ...chrono.target } : null,
      timeMs: chrono.timeMs,
      objectHeightMeters: chrono.objectHeightMeters,
    },
    wayback: {
      beforeReleaseNum: wayback.beforeReleaseNum,
      afterReleaseNum: wayback.afterReleaseNum,
      swipe: wayback.swipe,
      mode: wayback.mode,
      opacity: wayback.opacity,
    },
    timeline: {
      window: timeline.window,
      mode: timeline.mode,
      cursorMs: timeline.cursorMs,
    },
  };
}

/** Returns true if current workspace has analyst annotations, ruler points, or imported layers. */
export function hasActiveAnalystWork(): boolean {
  const annCount = useAnnotationStore.getState().annotations.length;
  const measureCount = useMeasureStore.getState().points.length;
  const importCount = useWorkspaceStore.getState().importedLayers.length;
  return annCount > 0 || measureCount > 0 || importCount > 0;
}

function mergeImportedLayers(
  existing: readonly ImportedLayer[],
  incoming: readonly ImportedLayer[],
): { layers: ImportedLayer[]; dropped: number } {
  const result = [...existing];
  const seenIds = new Set(existing.map((l) => l.id));
  let totalFeatures = existing.reduce((sum, l) => sum + l.featureCount, 0);
  let totalVertices = existing.reduce((sum, l) => sum + l.vertexCount, 0);
  let dropped = 0;

  for (const layer of incoming) {
    if (seenIds.has(layer.id)) continue;
    if (
      result.length >= MAX_IMPORTED_LAYERS ||
      totalFeatures + layer.featureCount > MAX_TOTAL_IMPORTED_FEATURES ||
      totalVertices + layer.vertexCount > MAX_TOTAL_IMPORTED_VERTICES
    ) {
      dropped += 1;
      continue;
    }
    seenIds.add(layer.id);
    result.push(layer);
    totalFeatures += layer.featureCount;
    totalVertices += layer.vertexCount;
  }

  return { layers: result, dropped };
}

function applyWorkspaceState(
  snapshot: WorkspaceSnapshot,
  incomingLayers: readonly ImportedLayer[],
  strategy: 'replace' | 'merge',
): { droppedLayers: number; keptExistingRuler: boolean } {
  const wb = useWorkbenchStore.getState();
  const annStore = useAnnotationStore.getState();
  const measureStore = useMeasureStore.getState();
  const chronoStore = useChronoStore.getState();
  const waybackStore = useWaybackStore.getState();
  const timelineStore = useTimelineStore.getState();
  const wsStore = useWorkspaceStore.getState();

  // Workbench camera, projection, layers & filters
  wb.setProjection(snapshot.projection);
  wb.setBuildings3dEnabled(snapshot.buildings3dEnabled);
  wb.setTerrain3dEnabled(snapshot.terrain3dEnabled);
  wb.setClusteringEnabled(snapshot.clusteringEnabled);
  wb.setActiveMode(snapshot.activeMode);
  wb.requestFlyTo({ ...snapshot.cameraPose });
  wb.selectEntity(null);

  const allEnabledIds = new Set<string>([
    ...wb.layers.map((l) => l.id),
    ...Object.keys(wb.enabledLayers),
    ...Object.keys(snapshot.enabledLayers),
  ]);
  for (const layerId of allEnabledIds) {
    const desired = snapshot.enabledLayers[layerId] ?? true;
    const current = wb.enabledLayers[layerId] ?? true;
    if (current !== desired) wb.toggleLayer(layerId);
  }

  // Clear ALL active layer filters before applying snapshot filters (I1)
  const allFilterIds = new Set<string>([
    ...wb.layers.map((l) => l.id),
    ...Object.keys(wb.layerFilters),
    ...Object.keys(snapshot.layerFilters),
  ]);
  for (const layerId of allFilterIds) {
    wb.resetLayerFilters(layerId);
  }
  for (const [layerId, filters] of Object.entries(snapshot.layerFilters)) {
    for (const [filterId, val] of Object.entries(filters)) {
      wb.setLayerFilter(layerId, filterId, val);
    }
  }

  // Chronolocation
  chronoStore.setTarget(snapshot.chrono.target);
  chronoStore.setTimeMs(snapshot.chrono.timeMs);
  chronoStore.setObjectHeightMeters(snapshot.chrono.objectHeightMeters);

  // Wayback
  waybackStore.setMode(snapshot.wayback.mode);
  waybackStore.setSwipe(snapshot.wayback.swipe);
  waybackStore.setOpacity(snapshot.wayback.opacity);
  if (snapshot.wayback.beforeReleaseNum) {
    waybackStore.setPicked('before', snapshot.wayback.beforeReleaseNum);
  }
  if (snapshot.wayback.afterReleaseNum) {
    waybackStore.setPicked('after', snapshot.wayback.afterReleaseNum);
  }

  // Timeline
  timelineStore.setWindow(snapshot.timeline.window);
  if (snapshot.timeline.mode === 'playback' && snapshot.timeline.cursorMs !== null) {
    timelineStore.enterPlayback(snapshot.timeline.cursorMs);
  } else {
    timelineStore.returnToLive();
  }

  // Annotations (replace or merge without silent loss)
  if (strategy === 'replace') {
    annStore.replaceAnnotations(snapshot.annotations);
  } else {
    const seen = new Set(annStore.annotations.map((a) => a.id));
    const merged = [
      ...annStore.annotations,
      ...snapshot.annotations.filter((a) => !seen.has(a.id)),
    ].slice(0, MAX_ANNOTATIONS);
    annStore.replaceAnnotations(merged);
  }

  // Measure ruler (notify when merge preserves existing ruler over incoming one - m2)
  let keptExistingRuler = false;
  if (strategy === 'replace') {
    measureStore.setPoints(snapshot.measurePoints, snapshot.measurePoints.length > 0);
  } else if (measureStore.points.length === 0 && snapshot.measurePoints.length > 0) {
    measureStore.setPoints(snapshot.measurePoints, true);
  } else if (measureStore.points.length > 0 && snapshot.measurePoints.length > 0) {
    keptExistingRuler = true;
  }

  // Imported layers
  let droppedLayers = 0;
  if (strategy === 'replace') {
    useWorkspaceStore.setState({
      importedLayers: [...incomingLayers],
      selectedImportedRef: null,
    });
  } else {
    const merged = mergeImportedLayers(wsStore.importedLayers, incomingLayers);
    droppedLayers = merged.dropped;
    useWorkspaceStore.setState({
      importedLayers: merged.layers,
      selectedImportedRef: null,
    });
  }

  return { droppedLayers, keptExistingRuler };
}

export interface WorkspaceState {
  open: boolean;
  importedLayers: ImportedLayer[];
  selectedImportedRef: SelectedImportedFeatureRef | null;
  sessions: SavedSession[];
  corruptSessionCount: number;
  rawInvalidSessionEntries: unknown[];
  storageError: boolean;
  pendingRestore: PendingWorkspaceRestore | null;

  setOpen: (open: boolean) => void;
  addImportedLayer: (layer: ImportedLayer) => AddLayerResult;
  toggleImportedLayer: (id: string) => void;
  removeImportedLayer: (id: string) => void;
  selectImportedFeature: (ref: SelectedImportedFeatureRef | null) => void;
  clearImportedLayers: () => void;

  saveSession: (name: string) => SaveSessionResult;
  requestRestoreSession: (id: string) => RestoreResult;
  requestRestoreBundle: (bundle: InvestigationBundle) => RestoreResult;
  confirmPendingRestore: (strategy: 'replace' | 'merge') => {
    droppedLayers: number;
    keptExistingRuler: boolean;
  };
  cancelPendingRestore: () => void;
  deleteSession: (id: string) => void;
  clearCorruptSessions: () => void;
  reloadSessionsFromStorage: () => void;
}

const initialLoaded = loadSavedSessionsDetailed();

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  open: false,
  importedLayers: [],
  selectedImportedRef: null,
  sessions: initialLoaded.sessions,
  corruptSessionCount: initialLoaded.corruptCount,
  rawInvalidSessionEntries: initialLoaded.rawInvalidEntries,
  storageError: false,
  pendingRestore: null,

  setOpen: (open) => set(open ? { open: true } : { open: false, pendingRestore: null }),

  addImportedLayer: (layer) => {
    const validated = importedLayerSchema.safeParse(layer);
    if (!validated.success) {
      return { ok: false, error: 'Imported layer failed schema validation.' };
    }
    const current = get().importedLayers;
    if (current.length >= MAX_IMPORTED_LAYERS) {
      return {
        ok: false,
        error: `Maximum ${MAX_IMPORTED_LAYERS} local imported layers reached.`,
      };
    }
    const totalFeatures = current.reduce((sum, l) => sum + l.featureCount, 0);
    if (totalFeatures + validated.data.featureCount > MAX_TOTAL_IMPORTED_FEATURES) {
      return {
        ok: false,
        error: `Total imported features exceed ${MAX_TOTAL_IMPORTED_FEATURES.toLocaleString()} cap.`,
      };
    }
    const totalVertices = current.reduce((sum, l) => sum + l.vertexCount, 0);
    if (totalVertices + validated.data.vertexCount > MAX_TOTAL_IMPORTED_VERTICES) {
      return {
        ok: false,
        error: `Total imported vertices exceed ${MAX_TOTAL_IMPORTED_VERTICES.toLocaleString()} cap.`,
      };
    }
    set({ importedLayers: [...current, validated.data] });
    return { ok: true };
  },

  toggleImportedLayer: (id) =>
    set((s) => ({
      importedLayers: s.importedLayers.map((l) =>
        l.id === id ? { ...l, visible: !l.visible } : l,
      ),
      selectedImportedRef:
        s.selectedImportedRef?.layerId === id ? null : s.selectedImportedRef,
    })),

  removeImportedLayer: (id) =>
    set((s) => ({
      importedLayers: s.importedLayers.filter((l) => l.id !== id),
      selectedImportedRef:
        s.selectedImportedRef?.layerId === id ? null : s.selectedImportedRef,
    })),

  selectImportedFeature: (selectedImportedRef) => {
    if (selectedImportedRef) {
      useWorkbenchStore.getState().selectEntity(null);
    }
    set({ selectedImportedRef });
  },

  clearImportedLayers: () => set({ importedLayers: [], selectedImportedRef: null }),

  saveSession: (rawName) => {
    const { importedLayers, sessions, rawInvalidSessionEntries } = get();
    // Never silently drop the oldest saved session at the 20-session cap (I2)
    if (sessions.length >= MAX_SAVED_SESSIONS) {
      return { ok: false, reason: 'limit_reached', omittedImportedLayers: false };
    }
    const cleanName = sanitizePlainText(rawName, MAX_SESSION_NAME) || 'Untitled session';
    const workspace = captureCurrentWorkspaceSnapshot();
    const wb = useWorkbenchStore.getState();

    const importedBytes = new TextEncoder().encode(
      JSON.stringify(importedLayers),
    ).byteLength;
    const omitImports = importedBytes > MAX_SESSION_IMPORT_BYTES;
    const savedImports = omitImports ? [] : importedLayers;
    const containsDemoData =
      wb.demoMode ||
      wb.layers.some((l) => l.health.status === 'demo') ||
      savedImports.some((l) => l.containsDemoData);

    const candidate: SavedSession = {
      id: nextSessionId(),
      name: cleanName,
      savedAt: new Date().toISOString(),
      schemaVersion: 1,
      workspace,
      importedLayers: savedImports,
      ...(omitImports ? { omittedImportedLayers: true } : {}),
      ...(containsDemoData ? { containsDemoData: true } : {}),
    };

    const parsed = savedSessionSchema.safeParse(candidate);
    if (!parsed.success) {
      return { ok: false, reason: 'validation_error', omittedImportedLayers: false };
    }

    const next = [parsed.data, ...sessions];
    // Persist BEFORE updating state: if quota is full, do not list an ephemeral session (I3)
    const savedOk = persistSessions(next, rawInvalidSessionEntries);
    if (!savedOk) {
      set({ storageError: true });
      return { ok: false, reason: 'storage_error', omittedImportedLayers: false };
    }
    set({ sessions: next, storageError: false });
    return { ok: true, omittedImportedLayers: omitImports };
  },

  requestRestoreSession: (id) => {
    const session = get().sessions.find((s) => s.id === id);
    if (!session) return { status: 'error', error: 'Session not found.' };
    const validated = savedSessionSchema.safeParse(session);
    if (!validated.success) {
      return { status: 'error', error: 'Saved session failed validation.' };
    }
    if (hasActiveAnalystWork()) {
      set({
        pendingRestore: {
          kind: 'session',
          label: validated.data.name,
          workspace: validated.data.workspace,
          importedLayers: validated.data.importedLayers,
          containsDemoData: Boolean(validated.data.containsDemoData),
        },
      });
      return { status: 'confirm_required' };
    }
    const { droppedLayers, keptExistingRuler } = applyWorkspaceState(
      validated.data.workspace,
      validated.data.importedLayers,
      'replace',
    );
    return { status: 'applied', droppedLayers, keptExistingRuler };
  },

  requestRestoreBundle: (bundle) => {
    // Propagate DEMO provenance onto imported layers if the bundle came strictly from DEMO mode
    const layersWithProvenance =
      bundle.metadata.demoMode && bundle.metadata.dataMode === 'demo'
        ? bundle.importedLayers.map((l) => ({
            ...l,
            containsDemoData: true,
            features: l.features.map((f) => ({
              ...f,
              properties: { ...f.properties, simulated: true },
            })),
          }))
        : bundle.importedLayers;

    const label = bundle.metadata.sessionName || 'Investigation bundle';
    if (hasActiveAnalystWork()) {
      set({
        pendingRestore: {
          kind: 'bundle',
          label,
          workspace: bundle.workspace,
          importedLayers: layersWithProvenance,
          containsDemoData: bundle.metadata.demoMode,
        },
      });
      return { status: 'confirm_required' };
    }
    const { droppedLayers, keptExistingRuler } = applyWorkspaceState(
      bundle.workspace,
      layersWithProvenance,
      'replace',
    );
    return { status: 'applied', droppedLayers, keptExistingRuler };
  },

  confirmPendingRestore: (strategy) => {
    const pending = get().pendingRestore;
    if (!pending) return { droppedLayers: 0, keptExistingRuler: false };
    const result = applyWorkspaceState(
      pending.workspace,
      pending.importedLayers,
      strategy,
    );
    set({ pendingRestore: null });
    return result;
  },

  cancelPendingRestore: () => set({ pendingRestore: null }),

  deleteSession: (id) => {
    const { sessions, rawInvalidSessionEntries } = get();
    const next = sessions.filter((s) => s.id !== id);
    const savedOk = persistSessions(next, rawInvalidSessionEntries);
    set({ sessions: next, storageError: !savedOk });
  },

  clearCorruptSessions: () => {
    const { sessions } = get();
    const savedOk = persistSessions(sessions, []);
    set({
      corruptSessionCount: 0,
      rawInvalidSessionEntries: [],
      storageError: !savedOk,
    });
  },

  reloadSessionsFromStorage: () => {
    const loaded = loadSavedSessionsDetailed();
    set({
      sessions: loaded.sessions,
      corruptSessionCount: loaded.corruptCount,
      rawInvalidSessionEntries: loaded.rawInvalidEntries,
    });
  },
}));
