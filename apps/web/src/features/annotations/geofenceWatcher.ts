import { applyLayerFilters, pointInArea } from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useAnnotationStore, type GeofenceAlert } from './useAnnotationStore';

interface Baseline {
  signature: string;
  inside: Map<string, string>;
}

/**
 * Raises alerts when entities of enabled, filtered layers enter or leave an area.
 * The first reading of each area and layer is a silent baseline, and so is any
 * reading after its filters change or the layer goes empty. Returns a disposer.
 */
export function startGeofenceWatcher(): () => void {
  const baselines = new Map<string, Baseline>();

  function evaluate(): void {
    const { layers, layerData, enabledLayers, layerFilters } =
      useWorkbenchStore.getState();
    const areas = useAnnotationStore
      .getState()
      .annotations.filter((a) => a.kind === 'area');
    const alerts: Array<Omit<GeofenceAlert, 'id'>> = [];
    const seen = new Set<string>();

    for (const layer of areas.length > 0 ? layers : []) {
      const features = layerData[layer.id]?.features ?? [];
      if (enabledLayers[layer.id] === false || features.length === 0) continue;
      const filters = layerFilters[layer.id];
      const visible = applyLayerFilters(features, layer.filters, filters);
      const present = new Set(features.map((f) => f.properties.id));
      const signature = JSON.stringify(filters ?? {});

      for (const area of areas) {
        const key = `${area.id}|${layer.id}`;
        seen.add(key);
        const inside = new Map<string, string>();
        for (const feature of visible) {
          if (feature.geometry.type !== 'Point') continue;
          const [lon = 0, lat = 0] = feature.geometry.coordinates;
          if (pointInArea({ lon, lat }, area.ring)) {
            inside.set(feature.properties.id, feature.properties.label);
          }
        }
        const previous = baselines.get(key);
        baselines.set(key, { signature, inside });
        if (!previous || previous.signature !== signature) continue;

        const event = (type: 'enter' | 'exit', entityLabel: string) =>
          alerts.push({
            type,
            entityLabel,
            areaName: area.name,
            at: new Date().toISOString(),
            simulated: layer.health.status === 'demo',
          });
        for (const [id, label] of inside) {
          if (!previous.inside.has(id)) event('enter', label);
        }
        // Entities that vanished from the feed did not necessarily leave.
        for (const [id, label] of previous.inside) {
          if (!inside.has(id) && present.has(id)) event('exit', label);
        }
      }
    }

    for (const key of baselines.keys()) {
      if (!seen.has(key)) baselines.delete(key);
    }
    if (alerts.length > 0) useAnnotationStore.getState().pushAlerts(alerts);
  }

  const unsubWorkbench = useWorkbenchStore.subscribe((state, prev) => {
    if (
      state.layers !== prev.layers ||
      state.layerData !== prev.layerData ||
      state.enabledLayers !== prev.enabledLayers ||
      state.layerFilters !== prev.layerFilters
    ) {
      evaluate();
    }
  });
  const unsubAnnotations = useAnnotationStore.subscribe((state, prev) => {
    if (state.annotations !== prev.annotations) evaluate();
  });
  evaluate();

  return () => {
    unsubWorkbench();
    unsubAnnotations();
  };
}
