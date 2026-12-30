import { create } from 'zustand';
import type { TimelineWindow } from '@openargos/shared';

export type TimelineSpeed = 1 | 5 | 15 | 60;

export interface TimelineState {
  open: boolean;
  window: TimelineWindow;
  mode: 'live' | 'playback';
  /** Active UTC playback timestamp in epoch ms (`null` when `mode === 'live'`). */
  cursorMs: number | null;
  playing: boolean;
  speed: TimelineSpeed;
  /** Bumped when history buffer records new samples so open HUD coverage refreshes cleanly. */
  historyRevision: number;

  setOpen: (open: boolean) => void;
  setWindow: (window: TimelineWindow) => void;
  enterPlayback: (cursorMs: number) => void;
  seekTo: (cursorMs: number) => void;
  returnToLive: () => void;
  setPlaying: (playing: boolean) => void;
  setSpeed: (speed: TimelineSpeed) => void;
  bumpHistoryRevision: () => void;
  reset: () => void;
}

const INITIAL_STATE = {
  open: false,
  window: '1h' as TimelineWindow,
  mode: 'live' as const,
  cursorMs: null as number | null,
  playing: false,
  speed: 5 as TimelineSpeed,
  historyRevision: 0,
};

/**
 * Isolated Zustand store for temporal filtering and trajectory playback.
 * Kept separate from `useWorkbenchStore` so scrubbing/playback ticks never
 * re-render the root App shell or unrelated HUD panels.
 */
export const useTimelineStore = create<TimelineState>((set) => ({
  ...INITIAL_STATE,

  setOpen: (open) => set(open ? { open: true } : { open: false, playing: false }),

  setWindow: (window) => set({ window }),

  enterPlayback: (cursorMs) =>
    set({
      open: true,
      mode: 'playback',
      cursorMs: Math.round(cursorMs),
    }),

  seekTo: (cursorMs) =>
    set({
      mode: 'playback',
      cursorMs: Math.round(cursorMs),
    }),

  returnToLive: () =>
    set({
      mode: 'live',
      cursorMs: null,
      playing: false,
    }),

  setPlaying: (playing) =>
    set((s) => {
      if (!playing) return { playing: false };
      return { playing: true, mode: 'playback', cursorMs: s.cursorMs ?? Date.now() };
    }),

  setSpeed: (speed) => set({ speed }),

  bumpHistoryRevision: () => set((s) => ({ historyRevision: s.historyRevision + 1 })),

  reset: () => set({ ...INITIAL_STATE }),
}));
