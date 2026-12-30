import { create } from 'zustand';
import { MAX_MEASURE_PERMALINK_POINTS, type LonLat } from '@openargos/shared';

const MAX_POINTS = MAX_MEASURE_PERMALINK_POINTS;

export interface MeasureState {
  active: boolean;
  points: LonLat[];
  setActive: (active: boolean) => void;
  addPoint: (point: LonLat) => void;
  setPoints: (points: LonLat[], active?: boolean) => void;
  undo: () => void;
  clear: () => void;
}

/** State of the geodesic ruler; points survive switching workbench modes. */
export const useMeasureStore = create<MeasureState>((set) => ({
  active: false,
  points: [],
  setActive: (active) => set(active ? { active } : { active, points: [] }),
  addPoint: (point) =>
    set((s) => (s.points.length >= MAX_POINTS ? s : { points: [...s.points, point] })),
  setPoints: (points, active) =>
    set((s) => ({
      points: points.slice(0, MAX_POINTS),
      active: active ?? s.active,
    })),
  undo: () => set((s) => ({ points: s.points.slice(0, -1) })),
  clear: () => set({ points: [] }),
}));
