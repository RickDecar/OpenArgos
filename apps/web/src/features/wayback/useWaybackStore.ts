import { create } from 'zustand';
import type { WaybackMode } from '@openargos/shared';

export interface WaybackState {
  beforeReleaseNum: number | null;
  afterReleaseNum: number | null;
  beforeDate: string | null;
  afterDate: string | null;
  swipe: number;
  mode: WaybackMode;
  opacity: number;
  /** Blink phase: whether the right release is the one on screen. */
  blinkShowAfter: boolean;
  setMode: (mode: WaybackMode) => void;
  setOpacity: (opacity: number) => void;
  toggleBlink: () => void;
  setPicked: (side: 'before' | 'after', releaseNum: number) => void;
  setResolvedDates: (beforeDate: string | null, afterDate: string | null) => void;
  setSwipe: (swipe: number) => void;
  reset: () => void;
}

const INITIAL_STATE = {
  beforeReleaseNum: null,
  afterReleaseNum: null,
  beforeDate: null,
  afterDate: null,
  swipe: 50,
  mode: 'swipe' as WaybackMode,
  opacity: 50,
  blinkShowAfter: true,
};

export const useWaybackStore = create<WaybackState>((set) => ({
  ...INITIAL_STATE,
  setPicked: (side, releaseNum) => {
    if (!Number.isInteger(releaseNum) || releaseNum <= 0) return;
    set(
      side === 'before'
        ? { beforeReleaseNum: releaseNum }
        : { afterReleaseNum: releaseNum },
    );
  },
  setResolvedDates: (beforeDate, afterDate) => set({ beforeDate, afterDate }),
  setSwipe: (swipe) => {
    if (!Number.isFinite(swipe)) return;
    set({ swipe: Math.round(Math.min(100, Math.max(0, swipe))) });
  },
  setMode: (mode) => set({ mode, blinkShowAfter: true }),
  setOpacity: (opacity) => {
    if (!Number.isFinite(opacity)) return;
    set({ opacity: Math.round(Math.min(100, Math.max(0, opacity))) });
  },
  toggleBlink: () => set((s) => ({ blinkShowAfter: !s.blinkShowAfter })),
  reset: () => set({ ...INITIAL_STATE }),
}));
