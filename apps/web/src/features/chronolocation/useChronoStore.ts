import { create } from 'zustand';

export interface ChronoState {
  /** Analysed point; `null` follows the camera centre. */
  target: { lon: number; lat: number } | null;
  /** Instant being analysed, UTC epoch milliseconds. */
  timeMs: number;
  objectHeightMeters: number;
  setTarget: (target: { lon: number; lat: number } | null) => void;
  setTimeMs: (timeMs: number) => void;
  setObjectHeightMeters: (meters: number) => void;
}

export const useChronoStore = create<ChronoState>((set) => ({
  target: null,
  timeMs: Date.now(),
  objectHeightMeters: 20,
  setTarget: (target) => set({ target }),
  setTimeMs: (timeMs) => {
    if (Number.isFinite(timeMs)) set({ timeMs });
  },
  setObjectHeightMeters: (meters) => {
    if (Number.isFinite(meters)) {
      set({ objectHeightMeters: Math.min(Math.max(meters, 0), 1000) });
    }
  },
}));
