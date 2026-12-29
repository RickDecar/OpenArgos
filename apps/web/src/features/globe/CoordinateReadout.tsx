import { memo } from 'react';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { formatCoordDecimal } from '../../lib/geoFormat';

/**
 * Isolated bottom-left coordinate readout subscribed solely to `cameraPose`
 * so panning/zooming never re-renders the root shell or sibling HUD panels.
 */
export const CoordinateReadout = memo(function CoordinateReadout() {
  const cameraPose = useWorkbenchStore((s) => s.cameraPose);
  const flat = useWorkbenchStore((s) => s.activeMode === 'wayback');

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex items-center gap-3 rounded-md border border-slate-800/90 bg-slate-950/85 px-3 py-1.5 font-mono text-[11px] text-slate-300 backdrop-blur-md">
      <span>{formatCoordDecimal(cameraPose.lon, cameraPose.lat)}</span>
      <span className="text-slate-600">|</span>
      <span>Z {cameraPose.zoom.toFixed(1)}</span>
      <span className="hidden text-slate-600 sm:inline">|</span>
      <span className="hidden sm:inline">
        {flat ? '2D' : `PITCH ${cameraPose.pitch}°`}
      </span>
    </div>
  );
});
