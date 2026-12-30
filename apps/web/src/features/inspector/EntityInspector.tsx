import {
  AlertTriangle,
  Camera,
  Compass,
  Crosshair,
  Gauge,
  Layers,
  Mountain,
  Plane,
  Route,
  Satellite,
  Ship,
  Video,
  X,
} from 'lucide-react';
import type { LayerCategory } from '@openargos/shared';
import { trailOf, useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useTimelineStore } from '../timeline/useTimelineStore';
import { clientHistoryBuffer } from '../timeline/historyRecorder';
import { resolveVisibleLayerFeatures } from '../timeline/timelineProjector';
import { useT } from '../../i18n/useLocaleStore';
import {
  formatCoordDecimal,
  formatCoordDms,
  knotsToKmh,
  metersToFeet,
} from '../../lib/geoFormat';

function resolveCategoryIcon(category: LayerCategory) {
  switch (category) {
    case 'aviation':
      return Plane;
    case 'maritime':
      return Ship;
    case 'cameras':
      return Camera;
    case 'space':
      return Satellite;
    case 'hazards':
      return AlertTriangle;
    default:
      return Layers;
  }
}

/**
 * Right-hand drawer displaying live telemetry, WGS84 coordinates, track history,
 * and structured metadata for any selected OSINT entity.
 */
export function EntityInspector() {
  const selectedRef = useWorkbenchStore((s) => s.selectedRef);
  const layers = useWorkbenchStore((s) => s.layers);
  const tlOpen = useTimelineStore((s) => s.open);
  const tlMode = useTimelineStore((s) => s.mode);
  const tlWindow = useTimelineStore((s) => s.window);
  const tlCursorMs = useTimelineStore((s) => s.cursorMs);
  const inPlayback = tlMode === 'playback' && tlCursorMs !== null;
  const rawFeature = useWorkbenchStore((s) => {
    if (!s.selectedRef) return undefined;
    const live = s.layerData[s.selectedRef.layerId]?.features.find(
      (f) => f.properties.id === s.selectedRef?.entityId,
    );
    if (live) return live;
    // Archived buffer fallback is strictly for playback; in LIVE a vanished entity closes the panel (I4).
    if (!inPlayback) return undefined;
    return (
      clientHistoryBuffer.getSnapshot(s.selectedRef.layerId, s.selectedRef.entityId) ??
      undefined
    );
  });
  const layerFilters = useWorkbenchStore((s) =>
    s.selectedRef ? s.layerFilters[s.selectedRef.layerId] : undefined,
  );
  const selectEntity = useWorkbenchStore((s) => s.selectEntity);
  const selectedTrail = useWorkbenchStore((s) => s.selectedTrail);
  const requestFlyTo = useWorkbenchStore((s) => s.requestFlyTo);
  const openCameraModal = useWorkbenchStore((s) => s.openCameraModal);
  const t = useT();

  if (!selectedRef || !rawFeature) return null;

  const descriptor = layers.find((l) => l.id === rawFeature.properties.providerId);
  const projectedList = descriptor
    ? resolveVisibleLayerFeatures(descriptor, [rawFeature], layerFilters, {
        open: tlOpen,
        mode: tlMode,
        window: tlWindow,
        cursorMs: tlCursorMs,
      })
    : [rawFeature];
  const feature = projectedList[0] ?? rawFeature;
  const missingAtPlaybackCursor = inPlayback && projectedList.length === 0;

  const props = feature.properties;
  const trail = trailOf(selectedTrail, feature);
  const accentColor = descriptor?.styleHint.color ?? '#38bdf8';

  const elementEpoch =
    typeof props.metadata.elementEpoch === 'string'
      ? props.metadata.elementEpoch
      : undefined;
  const gpEpochAgeHours = elementEpoch
    ? Math.max(0, (Date.now() - Date.parse(elementEpoch)) / 3_600_000)
    : null;

  const coords =
    feature.geometry.type === 'Point' ? feature.geometry.coordinates : [0, 0];
  const lon = coords[0] ?? 0;
  const lat = coords[1] ?? 0;

  const Icon = resolveCategoryIcon(props.category);

  const metadataEntries = Object.entries(props.metadata).filter(
    ([, val]) => val !== undefined && val !== null && val !== '',
  );

  return (
    <aside
      aria-label={t('inspector.aria')}
      className="pointer-events-auto flex max-h-[calc(100vh-5.5rem)] w-84 flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/90 shadow-2xl backdrop-blur-md"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-slate-800/80 p-3.5">
        <div className="flex items-start gap-2.5">
          <div
            className="rounded-lg border p-2"
            style={{
              color: accentColor,
              borderColor: `${accentColor}66`,
              backgroundColor: `${accentColor}1a`,
            }}
          >
            <Icon className="h-4 w-4" />
          </div>
          <div>
            <span className="font-mono text-[10px] uppercase tracking-widest text-slate-400">
              {props.category} // {props.id}
            </span>
            <h3 className="text-sm font-bold tracking-wide text-slate-100">
              {props.label}
            </h3>
          </div>
        </div>
        <button
          type="button"
          aria-label={t('inspector.closeAria')}
          onClick={() => selectEntity(null)}
          className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Telemetry Body */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {inPlayback && tlCursorMs !== null && (
          <div
            role="status"
            className="rounded-lg border border-amber-500/50 bg-amber-500/15 px-2.5 py-1.5 font-mono text-[10px] text-amber-200"
          >
            <span className="font-bold">{t('inspector.playbackBadge')}</span> ·{' '}
            {new Date(tlCursorMs).toISOString().replace('T', ' ').slice(0, 19)} UTC
            {missingAtPlaybackCursor && (
              <>
                <p className="mt-1 text-amber-300/90">{t('inspector.noDataAtCursor')}</p>
                <button
                  type="button"
                  onClick={() => useTimelineStore.getState().returnToLive()}
                  className="mt-1.5 rounded border border-emerald-500/60 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 transition hover:bg-emerald-500/30"
                >
                  {t('timeline.returnLive')}
                </button>
              </>
            )}
          </div>
        )}

        {!missingAtPlaybackCursor &&
          gpEpochAgeHours !== null &&
          Number.isFinite(gpEpochAgeHours) && (
            <p className="font-mono text-[10px] text-slate-400">
              {t('inspector.gpEpochAge')}{' '}
              <span className="text-sky-300">{gpEpochAgeHours.toFixed(1)}h</span>
            </p>
          )}

        {/* Never display live coordinates/speed/altitude under a PLAYBACK badge (I3) */}
        {!missingAtPlaybackCursor && (
          <>
            {/* Coordinates */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  {t('inspector.position')}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    requestFlyTo({
                      lon,
                      lat,
                      zoom: props.category === 'cameras' ? 15.2 : 9.2,
                      pitch: props.category === 'cameras' ? 58 : 35,
                    })
                  }
                  className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 transition hover:bg-sky-500/20"
                >
                  <Crosshair className="h-3 w-3" /> {t('inspector.center')}
                </button>
              </div>
              <p className="mt-1 font-mono text-xs text-slate-100">
                {formatCoordDecimal(lon, lat)}
              </p>
              <p className="font-mono text-[10px] text-slate-400">
                {formatCoordDms(lon, lat)}
              </p>
            </div>

            {/* Key Telemetry Metrics */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
                <div className="flex items-center gap-1 font-mono text-[10px] text-slate-400">
                  <Compass className="h-3 w-3 text-sky-400" /> HDG
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-slate-100">
                  {props.headingDeg !== undefined
                    ? `${props.headingDeg.toFixed(0)}°`
                    : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
                <div className="flex items-center gap-1 font-mono text-[10px] text-slate-400">
                  <Gauge className="h-3 w-3 text-emerald-400" /> SPD
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-slate-100">
                  {props.speedKnots !== undefined
                    ? `${props.speedKnots.toFixed(1)} kt`
                    : '—'}
                </div>
                {props.speedKnots !== undefined && (
                  <div className="font-mono text-[9px] text-slate-500">
                    {knotsToKmh(props.speedKnots)} km/h
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
                <div className="flex items-center gap-1 font-mono text-[10px] text-slate-400">
                  <Mountain className="h-3 w-3 text-amber-400" /> ALT
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-slate-100">
                  {props.altitudeMeters !== undefined
                    ? `${Math.round(props.altitudeMeters)} m`
                    : '—'}
                </div>
                {props.altitudeMeters !== undefined && (
                  <div className="font-mono text-[9px] text-slate-500">
                    {metersToFeet(props.altitudeMeters).toLocaleString()} ft
                  </div>
                )}
              </div>
            </div>

            {/* Camera Feed Launch Button */}
            {props.category === 'cameras' && (
              <button
                type="button"
                onClick={() => openCameraModal(feature)}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-2 font-mono text-xs font-semibold text-amber-300 transition hover:bg-amber-500/25"
              >
                <Video className="h-4 w-4" /> {t('inspector.openCamera')}
              </button>
            )}

            {/* Recent Trail Summary */}
            {trail && trail.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  <span className="flex items-center gap-1">
                    <Route className="h-3 w-3 text-sky-400" />{' '}
                    {t('inspector.trackHistory')}
                  </span>
                  <span className="text-sky-300">{trail.length} pts</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  {t('inspector.trackProjected')}{' '}
                  <span className="font-mono text-slate-200">
                    {new Date(props.timestamp).toISOString().slice(11, 19)} UTC
                  </span>
                </p>
              </div>
            )}

            {/* Structured Metadata Table */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
              <div className="mb-2 font-mono text-[10px] uppercase tracking-wider text-slate-400">
                {t('inspector.metadata')}
              </div>
              <dl className="space-y-1.5 text-xs">
                {metadataEntries.map(([key, value]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-2 border-b border-slate-800/60 pb-1 last:border-b-0 last:pb-0"
                  >
                    <dt className="font-mono text-[10px] text-slate-400">{key}</dt>
                    <dd className="truncate font-mono text-[11px] text-slate-200">
                      {String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            {/* Attribution Footer */}
            <div className="border-t border-slate-800/80 pt-2 font-mono text-[10px] text-slate-500">
              {t('inspector.source')} {props.sourceAttribution}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
