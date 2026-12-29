import { useWorkbenchStore, type WorkbenchMode } from '../store/useWorkbenchStore';
import { formatCoordDecimal } from '../lib/geoFormat';

/** Isolated Milestone 3 preview overlay reading synced camera focus on demand. */
export function ModePlaceholderModal({
  mode,
}: {
  mode: Exclude<WorkbenchMode, 'globe'>;
}) {
  const cameraPose = useWorkbenchStore((s) => s.cameraPose);
  const setActiveMode = useWorkbenchStore((s) => s.setActiveMode);

  return (
    <div className="pointer-events-auto absolute inset-0 z-20 flex items-center justify-center bg-slate-950/70 p-6 backdrop-blur-sm">
      <div className="max-w-md rounded-xl border border-slate-700 bg-slate-950/95 p-6 text-center shadow-2xl">
        <span className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest text-sky-300">
          Scheduled for Milestone 3
        </span>
        <h2 className="mt-3 text-base font-bold text-white">
          {mode === 'chronolocation'
            ? 'Sun & Shadow Chronolocation'
            : 'Satellite Wayback Comparator'}
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          {mode === 'chronolocation'
            ? 'Client-side SunCalc ephemeris, interactive UTC/solar time slider, and geodesic shadow projection synced to the active camera coordinates.'
            : 'Split-screen swipe viewer over Esri World Imagery Wayback historical releases centered on the active camera coordinates.'}
        </p>
        <p className="mt-3 font-mono text-[11px] text-sky-300">
          Synced Camera Focus: {formatCoordDecimal(cameraPose.lon, cameraPose.lat)} (Z
          {cameraPose.zoom})
        </p>
        <button
          type="button"
          onClick={() => setActiveMode('globe')}
          className="mt-4 rounded-lg border border-sky-500/50 bg-sky-500/20 px-4 py-1.5 font-mono text-xs text-sky-200 transition hover:bg-sky-500/30"
        >
          Return to Live 3D Globe
        </button>
      </div>
    </div>
  );
}
