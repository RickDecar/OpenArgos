import { create } from 'zustand';
import {
  MAX_ANNOTATIONS,
  MAX_AREA_NAME,
  MAX_AREA_POINTS,
  MAX_NOTE_TEXT,
  annotationSchema,
  areaToPolygons,
  type Annotation,
  type LonLat,
} from '@openargos/shared';

export const STORAGE_KEY = 'openargos.annotations.v1';
const MAX_ALERTS = 50;

export type DraftKind = 'note' | 'area';

export interface GeofenceAlert {
  id: string;
  type: 'enter' | 'exit';
  areaName: string;
  entityLabel: string;
  at: string;
  simulated: boolean;
}

export interface AnnotationState {
  annotations: Annotation[];
  panelOpen: boolean;
  draft: { kind: DraftKind; points: LonLat[] } | null;
  alerts: GeofenceAlert[];
  unread: number;
  storageError: boolean;
  setPanelOpen: (open: boolean) => void;
  startDraft: (kind: DraftKind) => void;
  cancelDraft: () => void;
  addDraftPoint: (point: LonLat) => void;
  saveDraft: (text: string) => void;
  replaceAnnotations: (annotations: Annotation[]) => void;
  remove: (id: string) => void;
  pushAlerts: (alerts: Array<Omit<GeofenceAlert, 'id'>>) => void;
  clearAlerts: () => void;
}

/** Reads stored annotations, dropping anything that no longer validates. */
export function loadAnnotations(): Annotation[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_ANNOTATIONS).flatMap((item) => {
      const parsed = annotationSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  } catch (err) {
    console.warn('[OpenArgos] Could not read stored annotations', err);
    return [];
  }
}

function persist(annotations: Annotation[]): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(annotations));
    return true;
  } catch (err) {
    console.warn('[OpenArgos] Could not store annotations', err);
    return false;
  }
}

let sequence = 0;
function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence}`;
}

/** Notes, areas of interest, the drawing in progress and geofence alerts. */
export const useAnnotationStore = create<AnnotationState>((set, get) => ({
  annotations: loadAnnotations(),
  panelOpen: false,
  draft: null,
  alerts: [],
  unread: 0,
  storageError: false,
  setPanelOpen: (panelOpen) =>
    set(panelOpen ? { panelOpen, unread: 0 } : { panelOpen, draft: null }),
  startDraft: (kind) => set({ draft: { kind, points: [] } }),
  cancelDraft: () => set({ draft: null }),
  addDraftPoint: (point) =>
    set(({ draft }) => {
      if (!draft) return {};
      // A note has a single position: a new click moves it.
      if (draft.kind === 'note') return { draft: { ...draft, points: [point] } };
      if (draft.points.length >= MAX_AREA_POINTS) return {};
      return { draft: { ...draft, points: [...draft.points, point] } };
    }),
  saveDraft: (text) => {
    const { draft, annotations } = get();
    if (!draft || annotations.length >= MAX_ANNOTATIONS) return;
    const base = { id: nextId(draft.kind), createdAt: new Date().toISOString() };
    const areaCount = annotations.filter((a) => a.kind === 'area').length;
    const candidate =
      draft.kind === 'note'
        ? {
            ...base,
            kind: 'note',
            point: draft.points[0],
            text: text.trim().slice(0, MAX_NOTE_TEXT) || 'Note',
          }
        : {
            ...base,
            kind: 'area',
            ring: draft.points,
            name: text.trim().slice(0, MAX_AREA_NAME) || `Area ${areaCount + 1}`,
          };
    const parsed = annotationSchema.safeParse(candidate);
    if (!parsed.success) return;
    if (parsed.data.kind === 'area' && areaToPolygons(parsed.data.ring).length === 0) {
      return;
    }
    const next = [...annotations, parsed.data];
    set({ annotations: next, draft: null, storageError: !persist(next) });
  },
  replaceAnnotations: (incoming) => {
    const valid = incoming.slice(0, MAX_ANNOTATIONS).flatMap((item) => {
      const parsed = annotationSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
    set({ annotations: valid, draft: null, storageError: !persist(valid) });
  },
  remove: (id) => {
    const next = get().annotations.filter((a) => a.id !== id);
    set({ annotations: next, storageError: !persist(next) });
  },
  pushAlerts: (incoming) =>
    set((s) => ({
      alerts: [
        ...incoming.map((alert) => ({ ...alert, id: nextId('alert') })),
        ...s.alerts,
      ].slice(0, MAX_ALERTS),
      unread: s.panelOpen ? 0 : s.unread + incoming.length,
    })),
  clearAlerts: () => set({ alerts: [], unread: 0 }),
}));
