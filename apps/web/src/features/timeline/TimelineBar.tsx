import { useEffect, useState } from 'react';
import { Clock, Pause, Play, Radio, SkipBack, SkipForward, X } from 'lucide-react';
import {
  TIMELINE_WINDOWS,
  TIMELINE_WINDOW_MS,
  computeTimelineCoverage,
  type TimelineWindow,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useT } from '../../i18n/useLocaleStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { useWorkspaceStore } from '../workspace/useWorkspaceStore';
import { clientHistoryBuffer } from './historyRecorder';
import { useTimelineStore, type TimelineSpeed } from './useTimelineStore';

const NARROW_VIEWPORT_PX = 768;
const PLAYBACK_TICK_MS = 250;
const STEP_MS = 30_000;
const SPEEDS: readonly TimelineSpeed[] = [1, 5, 15, 60];

function formatUtcClock(ms: number): string {
  return `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

function formatDurationShort(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const hrs = sec / 3600;
  return `${hrs >= 10 ? Math.round(hrs) : hrs.toFixed(1)}h`;
}

/**
 * Compact temporal window filter (`1h / 6h / 24h`) and trajectory playback bar.
 * - Clearly distinguishes LIVE vs PLAYBACK (exact UTC time + DEMO badge when simulated).
 * - Never extrapolates or invents positions; displays real observed data coverage.
 * - Playback timer runs at 4 Hz and cleanly disposes on pause, mode switch, or unmount.
 */
export function TimelineBar() {
  const open = useTimelineStore((s) => s.open);
  const windowPreset = useTimelineStore((s) => s.window);
  const mode = useTimelineStore((s) => s.mode);
  const cursorMs = useTimelineStore((s) => s.cursorMs);
  const playing = useTimelineStore((s) => s.playing);
  const speed = useTimelineStore((s) => s.speed);
  const historyRevision = useTimelineStore((s) => s.historyRevision);
  const {
    setOpen,
    setWindow,
    seekTo,
    returnToLive,
    setPlaying,
    setSpeed,
    enterPlayback,
  } = useTimelineStore.getState();

  const layers = useWorkbenchStore((s) => s.layers);
  const enabledLayers = useWorkbenchStore((s) => s.enabledLayers);
  const demoMode = useWorkbenchStore((s) => s.demoMode);
  const t = useT();

  // Anchor clock refreshed every 1s only while the Timeline panel is open in LIVE mode
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!open || mode !== 'live') return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, mode]);

  // Stop active playback cleanly if leaving globe mode (unmount)
  useEffect(() => () => useTimelineStore.getState().setPlaying(false), []);

  // Deterministic 4 Hz playback timer (disposed cleanly on pause or unmount)
  useEffect(() => {
    if (!open || !playing) return;
    const id = window.setInterval(() => {
      const tl = useTimelineStore.getState();
      if (!tl.playing) return;
      const wb = useWorkbenchStore.getState();
      const cov = computeTimelineCoverage(
        clientHistoryBuffer,
        wb.layers,
        wb.enabledLayers,
        wb.layerData,
      );
      const maxMs = cov.latestMs ?? Date.now();
      const current = tl.cursorMs ?? maxMs;
      const next = current + PLAYBACK_TICK_MS * tl.speed;
      if (next >= maxMs) {
        tl.seekTo(maxMs);
        tl.setPlaying(false);
      } else {
        tl.seekTo(next);
      }
    }, PLAYBACK_TICK_MS);
    return () => window.clearInterval(id);
  }, [open, playing]);

  const togglePanel = () => {
    if (!open) {
      useMeasureStore.getState().setActive(false);
      useAnnotationStore.getState().setPanelOpen(false);
      useWorkspaceStore.getState().setOpen(false);
      if (window.innerWidth < NARROW_VIEWPORT_PX) {
        useWorkbenchStore.getState().setLayerPanelOpen(false);
      }
    }
    setOpen(!open);
  };

  // Compute honest coverage from live store & history buffer (only while panel is open)
  let coverageText = '';
  let outOfCoverage = false;
  let rangeStartMs = liveNowMs - TIMELINE_WINDOW_MS[windowPreset];
  let rangeEndMs = liveNowMs;
  if (open) {
    // Reading `historyRevision` ensures coverage recalculates on throttled buffer updates
    void historyRevision;
    const wb = useWorkbenchStore.getState();
    const cov = computeTimelineCoverage(
      clientHistoryBuffer,
      wb.layers,
      wb.enabledLayers,
      wb.layerData,
    );
    const windowMs = TIMELINE_WINDOW_MS[windowPreset];
    rangeEndMs = Math.max(liveNowMs, cov.latestMs ?? liveNowMs);
    rangeStartMs = rangeEndMs - windowMs;
    if (cursorMs !== null && cursorMs < rangeStartMs) {
      rangeStartMs = cursorMs;
    }

    if (mode === 'playback' && cursorMs !== null) {
      outOfCoverage =
        cov.earliestMs === null ||
        cov.latestMs === null ||
        cursorMs < cov.earliestMs ||
        cursorMs > cov.latestMs;
    }

    const parts: string[] = [];
    if (cov.trackEarliestMs !== null && cov.trackLatestMs !== null) {
      const span = Math.max(0, cov.trackLatestMs - cov.trackEarliestMs);
      const stepNote =
        cov.maxSampleStepMs !== null
          ? `, ${t('timeline.stepPrefix')}${formatDurationShort(cov.maxSampleStepMs)}`
          : '';
      parts.push(
        `${t('timeline.tracks')} ${formatDurationShort(span)} (${cov.trackEntityCount}${stepNote})`,
      );
    }
    if (cov.eventEarliestMs !== null && cov.eventLatestMs !== null) {
      const span = Math.max(0, cov.eventLatestMs - cov.eventEarliestMs);
      parts.push(`${t('timeline.events')} ${formatDurationShort(span)}`);
    }
    coverageText =
      parts.length > 0
        ? `${t('timeline.coverage')}: ${parts.join(' · ')}`
        : t('timeline.noHistoryYet');
  }

  const activeMs = mode === 'playback' && cursorMs !== null ? cursorMs : rangeEndMs;
  const clampedSliderMs = Math.min(rangeEndMs, Math.max(rangeStartMs, activeMs));
  const hasDemoEnabled =
    demoMode ||
    layers.some((l) => enabledLayers[l.id] !== false && l.health.status === 'demo');

  const handleTogglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    // Starting playback from LIVE (or at the very end) jumps to the earliest available track sample
    const wb = useWorkbenchStore.getState();
    const cov = computeTimelineCoverage(
      clientHistoryBuffer,
      wb.layers,
      wb.enabledLayers,
      wb.layerData,
    );
    const startTarget =
      mode === 'live' || (cursorMs !== null && cursorMs >= rangeEndMs - 1000)
        ? (cov.trackEarliestMs ?? Math.max(rangeStartMs, rangeEndMs - 5 * 60_000))
        : (cursorMs ?? rangeStartMs);
    enterPlayback(Math.min(rangeEndMs, Math.max(rangeStartMs, startTarget)));
    setPlaying(true);
  };

  const handleStep = (deltaMs: number) => {
    setPlaying(false);
    const base = mode === 'playback' && cursorMs !== null ? cursorMs : rangeEndMs;
    const next = Math.min(rangeEndMs, Math.max(rangeStartMs, base + deltaMs));
    seekTo(next);
  };

  const handleWindowChange = (preset: TimelineWindow) => {
    setWindow(preset);
  };

  return (
    <>
      <button
        type="button"
        aria-label={t('timeline.button')}
        aria-pressed={open}
        title={`${t('timeline.button')} (T)`}
        onClick={togglePanel}
        className={`absolute bottom-60 right-2.5 z-30 rounded-md border p-1.5 shadow-lg ${
          mode === 'playback'
            ? 'border-amber-400 bg-amber-500/25 text-amber-200'
            : open
              ? 'border-sky-400 bg-sky-500/20 text-sky-300'
              : 'border-slate-700 bg-slate-950/90 text-slate-300 hover:text-white'
        }`}
      >
        <Clock className="h-4 w-4" />
      </button>

      {open && (
        <section
          aria-label={t('timeline.section')}
          className="pointer-events-auto absolute left-3 right-14 top-14 z-30 rounded-xl border border-slate-700 bg-slate-950/95 p-3 font-mono text-[11px] text-slate-200 shadow-2xl backdrop-blur-md md:bottom-14 md:left-auto md:right-14 md:top-auto md:w-96"
        >
          {/* Status Row */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {mode === 'playback' ? (
                <span
                  data-testid="timeline-mode-badge"
                  className="shrink-0 rounded border border-amber-400/70 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-200"
                >
                  {t('timeline.playback')}
                </span>
              ) : (
                <span
                  data-testid="timeline-mode-badge"
                  className="flex shrink-0 items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-300"
                >
                  <Radio className="h-2.5 w-2.5" />
                  {t('timeline.live')}
                </span>
              )}
              {hasDemoEnabled && (
                <span className="shrink-0 rounded border border-sky-500/40 bg-sky-500/10 px-1 py-0.5 text-[9px] uppercase text-sky-300">
                  DEMO
                </span>
              )}
              <span
                data-testid="timeline-clock"
                className="truncate text-[11px] font-semibold text-slate-100"
              >
                {formatUtcClock(activeMs)}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {mode === 'playback' && (
                <button
                  type="button"
                  onClick={returnToLive}
                  className="rounded border border-emerald-500/60 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 transition hover:bg-emerald-500/30"
                >
                  {t('timeline.returnLive')}
                </button>
              )}
              <button
                type="button"
                aria-label={t('timeline.close')}
                onClick={() => setOpen(false)}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Scrubber Slider */}
          <div className="mt-2">
            <input
              type="range"
              aria-label={t('timeline.scrubberAria')}
              min={rangeStartMs}
              max={rangeEndMs}
              step={1000}
              value={clampedSliderMs}
              onChange={(e) => {
                setPlaying(false);
                seekTo(Number(e.target.value));
              }}
              className="h-1.5 w-full cursor-pointer accent-amber-400"
            />
            <div className="mt-0.5 flex justify-between text-[9px] text-slate-500">
              <span>{formatUtcClock(rangeStartMs).slice(11, 19)} UTC</span>
              <span>{formatUtcClock(rangeEndMs).slice(11, 19)} UTC</span>
            </div>
          </div>

          {/* Controls Row: Play/Step/Speed + Window Presets */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={t('timeline.stepBack')}
                title={t('timeline.stepBack')}
                onClick={() => handleStep(-STEP_MS)}
                className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-sky-500 hover:text-white"
              >
                <SkipBack className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label={playing ? t('timeline.pause') : t('timeline.play')}
                aria-pressed={playing}
                onClick={handleTogglePlay}
                className="flex items-center gap-1 rounded border border-sky-500/50 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/25"
              >
                {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                <span>{playing ? t('timeline.pause') : t('timeline.play')}</span>
              </button>
              <button
                type="button"
                aria-label={t('timeline.stepForward')}
                title={t('timeline.stepForward')}
                onClick={() => handleStep(STEP_MS)}
                className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-sky-500 hover:text-white"
              >
                <SkipForward className="h-3 w-3" />
              </button>
              <select
                aria-label={t('timeline.speedAria')}
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value) as TimelineSpeed)}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
              >
                {SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </div>

            <div
              role="group"
              aria-label={t('timeline.windowAria')}
              className="flex items-center gap-1"
            >
              {TIMELINE_WINDOWS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={windowPreset === preset}
                  onClick={() => handleWindowChange(preset)}
                  className={`rounded border px-1.5 py-0.5 text-[10px] transition ${
                    windowPreset === preset
                      ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Honest Real Coverage & Session Scope Footer (C1, D3) */}
          <div className="mt-2 space-y-1 border-t border-slate-800/80 pt-1.5 text-[10px]">
            {outOfCoverage && (
              <p
                role="status"
                data-testid="timeline-out-of-coverage"
                className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-amber-200"
              >
                {t('timeline.outOfCoverage')}
              </p>
            )}
            <p data-testid="timeline-coverage" className="text-slate-400">
              {coverageText}
            </p>
            <p className="text-[9px] text-slate-500">{t('timeline.sessionNote')}</p>
          </div>
        </section>
      )}
    </>
  );
}
