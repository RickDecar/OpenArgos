import { Ruler } from 'lucide-react';
import {
  MAX_MEASURE_PERMALINK_POINTS,
  distanceMeters,
  initialBearingDeg,
  METERS_PER_NAUTICAL_MILE,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { formatDistance } from './formatDistance';
import { useMeasureStore } from './useMeasureStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';

const NARROW_VIEWPORT_PX = 768;

/** Ruler toggle and readout (per-segment distance and initial bearing). */
export function MeasureTool() {
  const active = useMeasureStore((s) => s.active);
  const points = useMeasureStore((s) => s.points);
  const { setActive, undo, clear } = useMeasureStore.getState();

  const segments = points.slice(1).map((to, i) => {
    const from = points[i] ?? to;
    return {
      meters: distanceMeters(from, to),
      bearing: initialBearingDeg(from, to),
    };
  });
  const total = segments.reduce((sum, s) => sum + s.meters, 0);
  const atLimit = points.length >= MAX_MEASURE_PERMALINK_POINTS;

  const toggle = () => {
    if (!active) {
      const workbench = useWorkbenchStore.getState();
      workbench.selectEntity(null);
      useAnnotationStore.getState().setPanelOpen(false);
      if (window.innerWidth < NARROW_VIEWPORT_PX) workbench.setLayerPanelOpen(false);
    }
    setActive(!active);
  };

  const btnCls =
    'rounded border border-slate-700 px-2 py-0.5 hover:border-sky-500 disabled:opacity-40';

  return (
    <>
      <button
        type="button"
        aria-label="Measure distance"
        aria-pressed={active}
        title="Measure distance"
        onClick={toggle}
        className={`absolute bottom-36 right-2.5 z-30 rounded-md border p-1.5 shadow-lg ${
          active
            ? 'border-yellow-400 bg-yellow-400/20 text-yellow-300'
            : 'border-slate-700 bg-slate-950/90 text-slate-300 hover:text-white'
        }`}
      >
        <Ruler className="h-4 w-4" />
      </button>
      {active && (
        <section
          aria-label="Distance measurement"
          className="absolute bottom-14 right-14 z-30 w-60 rounded-xl border border-slate-700 bg-slate-950/95 p-3 font-mono text-[11px] text-slate-200 shadow-2xl"
        >
          <p className="text-sm font-bold text-yellow-300">{formatDistance(total)}</p>
          <p className="text-slate-400">
            {(total / METERS_PER_NAUTICAL_MILE).toFixed(2)} nm
            {points.length < 2 && ' · click the map to add points'}
          </p>
          {atLimit && (
            <p role="status" className="mt-1 text-[10px] text-amber-300">
              Max {MAX_MEASURE_PERMALINK_POINTS} points reached · undo or clear
            </p>
          )}
          {segments.length > 0 && (
            <ol className="mt-2 max-h-32 overflow-y-auto">
              {segments.map((s, i) => (
                <li key={i} className="flex justify-between gap-2">
                  <span>
                    {i + 1}. {formatDistance(s.meters)}
                  </span>
                  <span className="text-slate-400">{s.bearing.toFixed(0)}°</span>
                </li>
              ))}
            </ol>
          )}
          <div className="mt-2 flex gap-1.5">
            <button
              type="button"
              className={btnCls}
              onClick={undo}
              disabled={points.length === 0}
            >
              Undo
            </button>
            <button
              type="button"
              className={btnCls}
              onClick={clear}
              disabled={points.length === 0}
            >
              Clear
            </button>
          </div>
        </section>
      )}
    </>
  );
}
