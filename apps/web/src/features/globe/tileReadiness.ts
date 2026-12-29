import type maplibregl from 'maplibre-gl';

export interface BasemapReadinessHandle {
  /** Resets readiness (e.g. when a raster source switches tile URLs via `setTiles`). */
  reset: () => void;
  /** Removes all map event listeners registered by this tracker. */
  dispose: () => void;
}

/**
 * Tracks whether a specific basemap source (`openmaptiles` or `wayback`) has loaded at least
 * one tile and currently has no pending tile requests, writing `data-tiles-loaded="true"|"false"`
 * onto `element`. Deliberately ignores global `map.loaded()` / `areTilesLoaded()` so continuous
 * live GeoJSON telemetry updates never mark a loaded basemap as still loading.
 */
export function attachBasemapReadiness(
  map: maplibregl.Map,
  sourceId: string,
  element: HTMLElement | null,
): BasemapReadinessHandle {
  let hasLoadedTile = false;

  const setAttr = (ready: boolean) => {
    if (element) {
      element.dataset.tilesLoaded = String(ready);
    }
  };

  const sync = () => {
    const sourceLoaded =
      typeof map.isSourceLoaded === 'function' ? map.isSourceLoaded(sourceId) : false;
    setAttr(hasLoadedTile && sourceLoaded);
  };

  const onSourceData = (e: maplibregl.MapSourceDataEvent) => {
    if (e.sourceId !== sourceId) return;
    const tileState = (e.tile as { state?: string } | undefined)?.state;
    if (tileState === 'loaded') {
      hasLoadedTile = true;
    }
    sync();
  };

  const onMoveStart = () => {
    setAttr(false);
  };

  const onMoveEnd = () => {
    sync();
  };

  const onIdle = () => {
    sync();
  };

  setAttr(false);
  map.on('sourcedata', onSourceData);
  map.on('movestart', onMoveStart);
  map.on('moveend', onMoveEnd);
  map.on('idle', onIdle);

  return {
    reset() {
      hasLoadedTile = false;
      setAttr(false);
    },
    dispose() {
      map.off('sourcedata', onSourceData);
      map.off('movestart', onMoveStart);
      map.off('moveend', onMoveEnd);
      map.off('idle', onIdle);
    },
  };
}
