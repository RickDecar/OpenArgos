import { create } from 'zustand';
import type { LonLat } from '@openargos/shared';

const MAX_POINTS = 100;

export interface MeasureState {
  active: boolean;
  points: LonLat[];
  setActive: (active: boolean) => void;
  addPoint: (point: LonLat) => void;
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
  undo: () => set((s) => ({ points: s.points.slice(0, -1) })),
  clear: () => set({ points: [] }),
}));
