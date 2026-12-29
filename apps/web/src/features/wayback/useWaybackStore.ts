import { create } from 'zustand';

export interface WaybackState {
  beforeReleaseNum: number | null;
  afterReleaseNum: number | null;
  beforeDate: string | null;
  afterDate: string | null;
  swipe: number;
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
  reset: () => set({ ...INITIAL_STATE }),
}));
