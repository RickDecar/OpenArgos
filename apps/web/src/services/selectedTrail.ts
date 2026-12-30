import { entityDetailResponseSchema } from '@openargos/shared';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

/**
 * Keeps the selected entity's track up to date for layers that omit it from their
 * snapshots. Fetches once per position update; returns a function that stops
 * watching and cancels pending requests.
 */
export function watchSelectedTrail(apiUrl: string, fetchFn: typeof fetch): () => void {
  let selection = '';
  let requested = '';
  let controller = new AbortController();
  let sent = 0;
  let applied = 0;

  async function load(layerId: string, entityId: string): Promise<void> {
    const { signal } = controller;
    const sequence = ++sent;
    try {
      const res = await fetchFn(
        `${apiUrl}/api/layers/${encodeURIComponent(layerId)}/entities/${encodeURIComponent(entityId)}`,
        { signal },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { entity } = entityDetailResponseSchema.parse(await res.json());
      // Drop answers for a previous selection, or older than the one already shown.
      if (signal.aborted || sequence < applied) return;
      applied = sequence;
      useWorkbenchStore.setState({
        selectedTrail: { layerId, entityId, points: entity.properties.trail ?? [] },
      });
    } catch (err) {
      if (signal.aborted) return;
      console.warn('[OpenArgos] Could not load the entity track', err);
    }
  }

  const unsubscribe = useWorkbenchStore.subscribe((state) => {
    const ref = state.selectedRef;
    const current = ref ? `${ref.layerId}/${ref.entityId}` : '';
    if (current !== selection) {
      selection = current;
      requested = '';
      controller.abort();
      controller = new AbortController();
    }
    if (!ref) return;
    const layer = state.layers.find((l) => l.id === ref.layerId);
    if (!layer?.capabilities.supportsTrails || !layer.capabilities.supportsDetailFetch) {
      return;
    }
    const feature = state.layerData[ref.layerId]?.features.find(
      (f) => f.properties.id === ref.entityId,
    );
    if (!feature || feature.properties.trail) return;
    const key = feature.properties.timestamp;
    if (key === requested) return;
    requested = key;
    void load(ref.layerId, ref.entityId);
  });

  return () => {
    unsubscribe();
    controller.abort();
  };
}
