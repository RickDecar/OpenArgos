import { memo } from 'react';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { formatCoordDecimal } from '../../lib/geoFormat';

const TERRAIN_ATTRIBUTION_URL =
  'https://github.com/tilezen/joerd/blob/master/docs/attribution.md';

/**
 * Isolated bottom-left coordinate readout (plus active DEM terrain credit) subscribed
 * solely to camera pose and terrain state so panning never re-renders sibling HUD panels.
 */
export const CoordinateReadout = memo(function CoordinateReadout() {
  const cameraPose = useWorkbenchStore((s) => s.cameraPose);
  const activeMode = useWorkbenchStore((s) => s.activeMode);
  const terrain3dEnabled = useWorkbenchStore((s) => s.terrain3dEnabled);
  const flat = activeMode === 'wayback';
  const showTerrainCredit = terrain3dEnabled && activeMode === 'globe';

  return (
    <div
      // Stays above the basemap credit, which grows with the terrain sources.
      className={`pointer-events-none absolute bottom-[5.25rem] left-3 z-20 flex flex-col items-start gap-1.5 ${showTerrainCredit ? 'md:bottom-11' : 'md:bottom-3'}`}
    >
      {showTerrainCredit && (
        <a
          href={TERRAIN_ATTRIBUTION_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="3D Terrain data attribution (Mapzen Joerd / AWS Open Data)"
          className="pointer-events-auto max-w-[calc(100vw-5.5rem)] whitespace-normal rounded-md border border-slate-800/90 bg-slate-950/90 px-2.5 py-1 font-mono text-[10px] leading-snug text-slate-300 underline decoration-slate-600 underline-offset-2 backdrop-blur-md transition hover:border-sky-500/50 hover:text-sky-300"
        >
          DEM: © Mapzen / AWS Open Data (ArcticDEM, EU-DEM, USGS, ETOPO1, et al.)
        </a>
      )}
      <div className="flex items-center gap-3 rounded-md border border-slate-800/90 bg-slate-950/85 px-3 py-1.5 font-mono text-[11px] text-slate-300 backdrop-blur-md">
        <span>{formatCoordDecimal(cameraPose.lon, cameraPose.lat)}</span>
        <span className="text-slate-600">|</span>
        <span>Z {cameraPose.zoom.toFixed(1)}</span>
        <span className="hidden text-slate-600 sm:inline">|</span>
        <span className="hidden sm:inline">
          {flat ? '2D' : `PITCH ${cameraPose.pitch}°`}
        </span>
      </div>
    </div>
  );
});
