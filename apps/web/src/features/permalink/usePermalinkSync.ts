import { useEffect } from 'react';
import {
  parsePermalink,
  serializePermalink,
  type PermalinkState,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useChronoStore } from '../chronolocation/useChronoStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useWaybackStore } from '../wayback/useWaybackStore';
import { useTimelineStore } from '../timeline/useTimelineStore';

const DEFAULT_DEBOUNCE_MS = 500;

/**
 * Hydrates Zustand workbench, chronolocation, and wayback stores from a URL query string.
 * Designed to run once before React mounts so `GlobeViewport` initializes directly at the
 * permalink pose without camera flicker. Invalid/corrupt params are safely ignored via Zod.
 */
export function hydrateStoresFromUrl(search: string): void {
  if (!search || search === '?') return;
  const parsed = parsePermalink(search);
  const wb = useWorkbenchStore.getState();

  const nextPose = {
    lon: parsed.lon ?? wb.cameraPose.lon,
    lat: parsed.lat ?? wb.cameraPose.lat,
    zoom: parsed.zoom ?? wb.cameraPose.zoom,
    pitch: parsed.pitch ?? wb.cameraPose.pitch,
    bearing: parsed.bearing ?? wb.cameraPose.bearing,
  };

  const nextEnabledLayers = { ...wb.enabledLayers };
  if (parsed.disabledLayers) {
    for (const layerId of parsed.disabledLayers) {
      nextEnabledLayers[layerId] = false;
    }
  }

  useWorkbenchStore.setState({
    cameraPose: nextPose,
    ...(parsed.mode !== undefined ? { activeMode: parsed.mode } : {}),
    ...(parsed.projection !== undefined ? { projection: parsed.projection } : {}),
    ...(parsed.buildings !== undefined ? { buildings3dEnabled: parsed.buildings } : {}),
    ...(parsed.terrain !== undefined ? { terrain3dEnabled: parsed.terrain } : {}),
    ...(parsed.disabledLayers ? { enabledLayers: nextEnabledLayers } : {}),
    ...(parsed.layerFilters ? { layerFilters: parsed.layerFilters } : {}),
  });

  if (
    parsed.chronoTarget !== undefined ||
    parsed.chronoTimeIso !== undefined ||
    parsed.chronoHeightMeters !== undefined
  ) {
    const chronoPatch: Partial<ReturnType<typeof useChronoStore.getState>> = {};
    if (parsed.chronoTarget !== undefined) chronoPatch.target = parsed.chronoTarget;
    if (parsed.chronoTimeIso !== undefined) {
      const ms = Date.parse(parsed.chronoTimeIso);
      if (Number.isFinite(ms)) chronoPatch.timeMs = ms;
    }
    if (parsed.chronoHeightMeters !== undefined) {
      chronoPatch.objectHeightMeters = parsed.chronoHeightMeters;
    }
    useChronoStore.setState(chronoPatch);
  }

  if (
    parsed.waybackBefore !== undefined ||
    parsed.waybackAfter !== undefined ||
    parsed.waybackSwipe !== undefined ||
    parsed.waybackMode !== undefined ||
    parsed.waybackOpacity !== undefined
  ) {
    useWaybackStore.setState({
      ...(parsed.waybackBefore !== undefined
        ? { beforeReleaseNum: parsed.waybackBefore }
        : {}),
      ...(parsed.waybackAfter !== undefined
        ? { afterReleaseNum: parsed.waybackAfter }
        : {}),
      ...(parsed.waybackSwipe !== undefined ? { swipe: parsed.waybackSwipe } : {}),
      ...(parsed.waybackMode !== undefined ? { mode: parsed.waybackMode } : {}),
      ...(parsed.waybackOpacity !== undefined ? { opacity: parsed.waybackOpacity } : {}),
    });
  }

  if (parsed.measurePoints && parsed.measurePoints.length > 0) {
    useMeasureStore.setState({
      active: true,
      points: parsed.measurePoints,
    });
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      useWorkbenchStore.setState({ layerPanelOpen: false });
    }
  }

  if (parsed.timelineWindow !== undefined || parsed.timelineAtIso !== undefined) {
    const parsedMs = parsed.timelineAtIso ? Date.parse(parsed.timelineAtIso) : Number.NaN;
    const hasPlayback = Number.isFinite(parsedMs);
    useTimelineStore.setState({
      open: true,
      ...(parsed.timelineWindow !== undefined ? { window: parsed.timelineWindow } : {}),
      ...(hasPlayback ? { mode: 'playback', cursorMs: parsedMs, playing: false } : {}),
    });
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      useWorkbenchStore.setState({ layerPanelOpen: false });
    }
  }
}

/** Snapshots the current application state into a Zod-validated `PermalinkState`. */
export function snapshotPermalinkState(): PermalinkState {
  const wb = useWorkbenchStore.getState();
  const chrono = useChronoStore.getState();
  const wayback = useWaybackStore.getState();
  const measure = useMeasureStore.getState();
  const timeline = useTimelineStore.getState();

  const disabledLayers = Object.entries(wb.enabledLayers)
    .filter(([, enabled]) => enabled === false)
    .map(([id]) => id);

  return {
    mode: wb.activeMode,
    lon: wb.cameraPose.lon,
    lat: wb.cameraPose.lat,
    zoom: wb.cameraPose.zoom,
    pitch: wb.cameraPose.pitch,
    bearing: wb.cameraPose.bearing,
    projection: wb.projection,
    buildings: wb.buildings3dEnabled,
    terrain: wb.terrain3dEnabled,
    disabledLayers,
    layerFilters: wb.layerFilters,
    chronoTarget: chrono.target,
    chronoTimeIso: new Date(chrono.timeMs).toISOString(),
    chronoHeightMeters: chrono.objectHeightMeters,
    waybackBefore: wayback.beforeReleaseNum,
    waybackAfter: wayback.afterReleaseNum,
    waybackSwipe: wayback.swipe,
    waybackMode: wayback.mode,
    waybackOpacity: wayback.opacity,
    ...(measure.active && measure.points.length > 0
      ? { measurePoints: measure.points }
      : {}),
    ...(timeline.open || timeline.mode === 'playback'
      ? { timelineWindow: timeline.window }
      : {}),
    ...(timeline.mode === 'playback' && timeline.cursorMs !== null
      ? { timelineAtIso: new Date(timeline.cursorMs).toISOString() }
      : {}),
  };
}

/** Returns the full shareable permalink URL for the current workbench state. */
export function buildCurrentPermalinkUrl(): string {
  const query = serializePermalink(snapshotPermalinkState());
  return `${window.location.origin}${window.location.pathname}${query}`;
}

/**
 * Synchronizes workbench state to `window.location.search` via debounced `history.replaceState`
 * outside React's render loop so continuous panning or slider scrubbing never floods history.
 */
export function usePermalinkSync(debounceMs = DEFAULT_DEBOUNCE_MS): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastQuery = window.location.search;

    const flush = () => {
      timer = null;
      const nextQuery = serializePermalink(snapshotPermalinkState());
      if (nextQuery !== lastQuery) {
        lastQuery = nextQuery;
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${nextQuery}${window.location.hash}`,
        );
      }
    };

    const schedule = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    };

    const unsubWorkbench = useWorkbenchStore.subscribe((state, prev) => {
      if (
        state.activeMode !== prev.activeMode ||
        state.cameraPose !== prev.cameraPose ||
        state.projection !== prev.projection ||
        state.buildings3dEnabled !== prev.buildings3dEnabled ||
        state.terrain3dEnabled !== prev.terrain3dEnabled ||
        state.enabledLayers !== prev.enabledLayers ||
        state.layerFilters !== prev.layerFilters
      ) {
        schedule();
      }
    });
    const unsubChrono = useChronoStore.subscribe(schedule);
    const unsubWayback = useWaybackStore.subscribe((state, prev) => {
      if (
        state.beforeReleaseNum !== prev.beforeReleaseNum ||
        state.afterReleaseNum !== prev.afterReleaseNum ||
        state.swipe !== prev.swipe ||
        state.mode !== prev.mode ||
        state.opacity !== prev.opacity
      ) {
        schedule();
      }
    });
    const unsubMeasure = useMeasureStore.subscribe((state, prev) => {
      if (state.active !== prev.active || state.points !== prev.points) {
        schedule();
      }
    });
    const unsubTimeline = useTimelineStore.subscribe((state, prev) => {
      if (
        state.open !== prev.open ||
        state.window !== prev.window ||
        state.mode !== prev.mode ||
        state.cursorMs !== prev.cursorMs
      ) {
        schedule();
      }
    });

    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubWorkbench();
      unsubChrono();
      unsubWayback();
      unsubMeasure();
      unsubTimeline();
    };
  }, [debounceMs]);
}
