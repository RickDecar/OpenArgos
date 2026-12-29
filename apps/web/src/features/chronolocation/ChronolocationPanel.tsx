import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { formatCoordDecimal } from '../../lib/geoFormat';
import { useChronoStore } from './useChronoStore';
import { computeShadow, getSolarEvents, getSolarPosition } from './solar';

const DAY_MS = 86_400_000;
const INPUT =
  'w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100';

function hhmm(date: Date | null): string {
  return date ? `${date.toISOString().slice(11, 16)} UTC` : '—';
}

/** Sun & Shadow controls and readouts for the selected point and UTC instant. */
export function ChronolocationPanel() {
  const requestFlyTo = useWorkbenchStore((s) => s.requestFlyTo);
  const { target, timeMs, objectHeightMeters } = useChronoStore();
  const { setTarget, setTimeMs, setObjectHeightMeters } = useChronoStore.getState();
  // Only follow the camera while no point is pinned.
  const followed = useWorkbenchStore((s) => (target ? null : s.cameraPose));

  const { lon, lat } = target ?? followed ?? useWorkbenchStore.getState().cameraPose;
  const iso = new Date(timeMs).toISOString();
  const isoDate = iso.slice(0, 10);
  const dayStart = Date.parse(`${isoDate}T00:00:00Z`);
  const minutes = Math.floor((timeMs - dayStart) / 60_000);
  const sun = getSolarPosition(new Date(timeMs), lat, lon);
  const events = getSolarEvents(isoDate, lat, lon);
  const shadow = computeShadow(objectHeightMeters, sun);
  const solarTime = new Date(
    dayStart + (((((minutes + lon * 4) * 60_000) % DAY_MS) + DAY_MS) % DAY_MS),
  )
    .toISOString()
    .slice(11, 16);

  return (
    <section
      aria-label="Sun and shadow chronolocation"
      className="pointer-events-auto absolute left-3 top-3 z-20 max-h-[calc(100%-4rem)] w-72 space-y-3 overflow-y-auto rounded-xl border border-slate-700 bg-slate-950/95 p-3 text-xs text-slate-200 shadow-2xl"
    >
      <h2 className="font-mono text-sm font-bold text-white">Sun &amp; Shadow</h2>

      <div className="space-y-1">
        <p className="font-mono text-[11px] text-sky-300">
          {formatCoordDecimal(lon, lat)}
        </p>
        <p className="text-[10px] text-slate-400">
          {target ? 'Pinned point.' : 'Following the map centre.'} Click the map to pin.
        </p>
        <div className="flex gap-1">
          <button
            type="button"
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono"
            onClick={() => requestFlyTo({ lon, lat, zoom: 16, pitch: 45 })}
          >
            Zoom to point
          </button>
          {target && (
            <button
              type="button"
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono"
              onClick={() => setTarget(null)}
            >
              Unpin
            </button>
          )}
        </div>
      </div>

      <label className="block space-y-1">
        <span className="text-slate-400">Date (UTC)</span>
        <input
          type="date"
          className={INPUT}
          value={isoDate}
          onChange={(e) =>
            setTimeMs(Date.parse(`${e.target.value}T00:00:00Z`) + minutes * 60_000)
          }
        />
      </label>

      <label className="block space-y-1">
        <span className="text-slate-400">
          Time {iso.slice(11, 16)} UTC · ≈{solarTime} local solar
        </span>
        <input
          type="range"
          min={0}
          max={1439}
          className="w-full"
          aria-label="Time of day (UTC)"
          value={minutes}
          onChange={(e) => setTimeMs(dayStart + Number(e.target.value) * 60_000)}
        />
      </label>

      <label className="block space-y-1">
        <span className="text-slate-400">Object height (m)</span>
        <input
          type="number"
          min={0}
          max={1000}
          className={INPUT}
          value={objectHeightMeters}
          onChange={(e) => setObjectHeightMeters(Number(e.target.value))}
        />
      </label>

      <dl className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[11px]">
        <dt className="text-slate-400">Sun azimuth</dt>
        <dd>{sun.azimuthDeg.toFixed(1)}°</dd>
        <dt className="text-slate-400">Sun elevation</dt>
        <dd>{sun.altitudeDeg.toFixed(1)}°</dd>
        <dt className="text-slate-400">Shadow bearing</dt>
        <dd>{shadow ? `${shadow.bearingDeg.toFixed(1)}°` : '—'}</dd>
        <dt className="text-slate-400">Shadow length</dt>
        <dd>
          {shadow
            ? `${shadow.capped ? '≥ ' : ''}${shadow.lengthMeters.toFixed(1)} m`
            : 'No shadow'}
        </dd>
        <dt className="text-orange-300">Sunrise</dt>
        <dd>{hhmm(events.sunrise)}</dd>
        <dt className="text-yellow-300">Solar noon</dt>
        <dd>{hhmm(events.solarNoon)}</dd>
        <dt className="text-pink-300">Sunset</dt>
        <dd>{hhmm(events.sunset)}</dd>
      </dl>
      {events.polar && (
        <p role="status" className="text-amber-300">
          {events.polar === 'midnight-sun'
            ? 'Midnight sun: the sun does not set on this date.'
            : 'Polar night: the sun does not rise on this date.'}
        </p>
      )}
      <p className="text-[10px] text-slate-500">
        Flat-ground estimate; terrain and atmospheric refraction are not modelled.
      </p>
    </section>
  );
}
