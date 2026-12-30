import { ClientHistoryBuffer } from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useTimelineStore } from './useTimelineStore';

/**
 * Client-side bounded trajectory buffer (<= 10,000 entities x 64 samples, ~21.1 MB ceiling).
 * Lives outside React's render tree so incoming WS frames never trigger React re-renders.
 */
export const clientHistoryBuffer = new ClientHistoryBuffer();

let lastRevisionBumpMs = 0;
const COVERAGE_REFRESH_THROTTLE_MS = 2_000;

function ingestWorkbenchState(forceRevision = false): void {
  const { layerData, selectedTrail } = useWorkbenchStore.getState();
  const nowMs = Date.now();
  let recorded = false;

  for (const [layerId, collection] of Object.entries(layerData)) {
    if (!collection) continue;
    for (const feature of collection.features) {
      clientHistoryBuffer.recordFeature(layerId, feature, nowMs);
      recorded = true;
    }
  }

  if (selectedTrail && selectedTrail.points.length > 0) {
    const liveMatch = layerData[selectedTrail.layerId]?.features.find(
      (f) => f.properties.id === selectedTrail.entityId,
    );
    clientHistoryBuffer.recordTrail(
      selectedTrail.layerId,
      selectedTrail.entityId,
      selectedTrail.points,
      nowMs,
      liveMatch,
    );
    recorded = true;
  }

  // Only notify the Timeline HUD (when open) at a throttled cadence so WS ticks never spam React
  if (
    recorded &&
    useTimelineStore.getState().open &&
    (forceRevision || nowMs - lastRevisionBumpMs >= COVERAGE_REFRESH_THROTTLE_MS)
  ) {
    lastRevisionBumpMs = nowMs;
    useTimelineStore.getState().bumpHistoryRevision();
  }
}

/**
 * Subscribes to live telemetry snapshots outside React to populate `clientHistoryBuffer`.
 * Live WS updates NEVER overwrite or exit an active playback cursor.
 */
export function startHistoryRecorder(): () => void {
  ingestWorkbenchState(true);
  const unsub = useWorkbenchStore.subscribe((state, prev) => {
    const trailChanged = state.selectedTrail !== prev.selectedTrail;
    if (state.layerData !== prev.layerData || trailChanged) {
      ingestWorkbenchState(trailChanged);
    }
  });
  return () => unsub();
}

/** Clears the history buffer (used in unit tests). */
export function resetHistoryBuffer(): void {
  clientHistoryBuffer.clear();
  lastRevisionBumpMs = 0;
}
