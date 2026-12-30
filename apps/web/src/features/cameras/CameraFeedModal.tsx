import { useEffect, useRef, useState } from 'react';
import type { GeoEntityFeature } from '@openargos/shared';
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Radio,
  RefreshCw,
  ShieldCheck,
  Video,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useT } from '../../i18n/useLocaleStore';
import { formatCoordDecimal } from '../../lib/geoFormat';
import { resolveApiBaseUrl } from '../../services/apiConfig';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Inner modal content keyed by `entity.properties.id` so switching cameras immediately
 * resets snapshot state, object URLs, errors, and timestamps with zero frame carryover (R2).
 */
function CameraFeedModalContent({
  entity,
  onClose,
}: {
  entity: GeoEntityFeature;
  onClose: () => void;
}) {
  const [tick, setTick] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [snapshotObjectUrl, setSnapshotObjectUrl] = useState<string | null>(null);
  const [serverUpdatedTimestamp, setServerUpdatedTimestamp] = useState<string | null>(
    null,
  );
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const t = useT();

  const props = entity.properties;
  const meta = props.metadata;
  const streamFormat = String(meta.streamFormat ?? 'demo-synthetic');
  const streamUrl = typeof meta.streamUrl === 'string' ? meta.streamUrl : undefined;
  const sourcePageUrl =
    typeof meta.sourcePageUrl === 'string' ? meta.sourcePageUrl : undefined;
  const proxyMediaPath =
    typeof meta.proxyMediaPath === 'string' ? meta.proxyMediaPath : undefined;
  const refreshSeconds = Math.max(2, Number(meta.refreshSeconds ?? 30));

  const snapshotRequestUrl =
    streamFormat === 'snapshot' && proxyMediaPath
      ? `${resolveApiBaseUrl()}${proxyMediaPath}?t=${refreshNonce}`
      : undefined;

  // Focus management, Escape dismissal, and synthetic/snapshot refresh timers
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey) {
        if (
          document.activeElement === first ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          e.preventDefault();
          last.focus();
        }
      } else if (
        document.activeElement === last ||
        !dialogRef.current.contains(document.activeElement)
      ) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const hudTimer =
      streamFormat === 'demo-synthetic'
        ? window.setInterval(() => setTick((t) => t + 1), 1000)
        : null;
    const snapshotTimer =
      streamFormat === 'snapshot'
        ? window.setInterval(() => {
            setMediaError(null);
            setRefreshNonce((n) => n + 1);
          }, refreshSeconds * 1000)
        : null;

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (hudTimer !== null) window.clearInterval(hudTimer);
      if (snapshotTimer !== null) window.clearInterval(snapshotTimer);
      previouslyFocused?.focus();
    };
  }, [onClose, streamFormat, refreshSeconds]);

  // Fetch proxied snapshot cleanly, resetting image & timestamp immediately on entity/nonce change
  useEffect(() => {
    if (!snapshotRequestUrl) {
      setSnapshotObjectUrl(null);
      setServerUpdatedTimestamp(null);
      setLoadingSnapshot(false);
      return;
    }

    const controller = new AbortController();
    let createdObjectUrl: string | null = null;
    setLoadingSnapshot(true);
    setMediaError(null);

    void fetch(snapshotRequestUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const updatedHeader =
          res.headers.get('x-image-updated') ?? res.headers.get('last-modified');
        if (updatedHeader) {
          const parsedMs = Date.parse(updatedHeader);
          setServerUpdatedTimestamp(
            Number.isNaN(parsedMs)
              ? updatedHeader
              : `${new Date(parsedMs).toISOString().replace('T', ' ').slice(0, 19)} UTC`,
          );
        } else {
          setServerUpdatedTimestamp(null);
        }

        const blob = await res.blob();
        if (controller.signal.aborted) return;

        if (typeof URL.createObjectURL === 'function') {
          createdObjectUrl = URL.createObjectURL(blob);
          setSnapshotObjectUrl(createdObjectUrl);
        } else {
          setSnapshotObjectUrl(snapshotRequestUrl);
        }
        setLoadingSnapshot(false);
        setMediaError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setSnapshotObjectUrl(null);
        setServerUpdatedTimestamp(null);
        setLoadingSnapshot(false);
        setMediaError(
          `Snapshot unavailable from upstream camera (${
            err instanceof Error ? err.message : 'network error'
          }).`,
        );
      });

    return () => {
      controller.abort();
      if (createdObjectUrl && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [snapshotRequestUrl]);

  // Lazy-loaded HLS.js lifecycle when viewing an HLS `.m3u8` stream
  useEffect(() => {
    if (streamFormat !== 'hls' || !streamUrl || !videoRef.current) return;

    const videoEl = videoRef.current;
    let cancelled = false;
    let hlsInstance: { destroy: () => void } | null = null;

    void import('hls.js')
      .then(({ default: Hls }) => {
        if (cancelled) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: true, lowLatencyMode: true });
          hlsInstance = hls;
          hls.loadSource(streamUrl);
          hls.attachMedia(videoEl);
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data.fatal) {
              setMediaError(`HLS stream error (${data.details})`);
            }
          });
        } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
          videoEl.src = streamUrl;
        } else {
          setMediaError('HLS playback is not supported in this browser.');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMediaError('Failed to initialize HLS player.');
        }
      });

    return () => {
      cancelled = true;
      if (hlsInstance) {
        hlsInstance.destroy();
      } else {
        videoEl.removeAttribute('src');
      }
    };
  }, [streamFormat, streamUrl]);

  const coords = entity.geometry.type === 'Point' ? entity.geometry.coordinates : [0, 0];
  const simUtcNow = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const azimuth = Number(meta.azimuthDeg ?? 0);
  const fov = Number(meta.fovDeg ?? 80);

  const hudTimestampLabel =
    streamFormat === 'demo-synthetic'
      ? `${t('camera.simClock')} ${simUtcNow}`
      : streamFormat === 'hls'
        ? t('camera.liveStream')
        : loadingSnapshot && !snapshotObjectUrl
          ? t('camera.loading')
          : serverUpdatedTimestamp
            ? `${t('camera.updatedServer')} ${serverUpdatedTimestamp}`
            : t('camera.serverTimeUnavailable');

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="camera-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-slate-700 bg-slate-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Video className="h-4 w-4 text-amber-400" />
            <div>
              <h3
                id="camera-modal-title"
                className="text-sm font-semibold text-slate-100"
              >
                {props.label}
              </h3>
              <p className="font-mono text-[10px] text-slate-400">
                {String(meta.cameraId ?? props.id)} // {String(meta.operator ?? '')}
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label={t('camera.closeAria')}
            onClick={onClose}
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Safe Media Viewport */}
        <div className="relative aspect-video w-full overflow-hidden bg-slate-900">
          {streamFormat === 'hls' && (
            <video
              ref={videoRef}
              controls
              autoPlay
              muted
              playsInline
              aria-label={`Live HLS feed for ${props.label}`}
              className="h-full w-full bg-black object-contain"
            />
          )}

          {streamFormat === 'snapshot' && snapshotObjectUrl && (
            <img
              src={snapshotObjectUrl}
              alt={`Public webcam snapshot for ${props.label}`}
              className="h-full w-full bg-black object-contain"
            />
          )}

          {streamFormat === 'snapshot' &&
            loadingSnapshot &&
            !snapshotObjectUrl &&
            !mediaError && (
              <div className="flex h-full w-full items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span className="font-mono">{t('camera.loadingSnapshot')}</span>
              </div>
            )}

          {streamFormat === 'demo-synthetic' && (
            <svg
              viewBox="0 0 800 450"
              className="h-full w-full"
              role="img"
              aria-label={`Simulated camera feed for ${props.label}`}
            >
              <defs>
                <linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#040b18" />
                  <stop offset="58%" stopColor="#0e1e36" />
                  <stop offset="100%" stopColor="#08111f" />
                </linearGradient>
                <pattern
                  id="scanlines"
                  width="4"
                  height="4"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="4" height="1" fill="rgba(56,189,248,0.06)" />
                </pattern>
              </defs>

              <rect width="800" height="450" fill="url(#skyGrad)" />
              <path
                d="M0 300 L70 300 L70 250 L110 250 L110 280 L170 280 L170 210 L215 210 L215 290 L310 290 L310 235 L360 235 L360 275 L470 275 L470 220 L530 220 L530 295 L630 295 L630 245 L690 245 L690 290 L800 290 L800 450 L0 450 Z"
                fill="#0b1526"
                stroke="#1e3a5f"
                strokeWidth="1"
              />
              <circle
                cx={(120 + tick * 28) % 760}
                cy={332}
                r="4"
                fill="#f59e0b"
                opacity="0.85"
              />
              <circle
                cx={(640 - ((tick * 19) % 580) + 580) % 760}
                cy={352}
                r="3.5"
                fill="#38bdf8"
                opacity="0.8"
              />
              <g stroke="rgba(148,163,184,0.35)" strokeWidth="1">
                <line x1="370" y1="225" x2="430" y2="225" />
                <line x1="400" y1="195" x2="400" y2="255" />
                <circle cx="400" cy="225" r="46" fill="none" strokeDasharray="4 4" />
              </g>
              <rect width="800" height="450" fill="url(#scanlines)" />
            </svg>
          )}

          {mediaError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/85 p-6 text-center">
              <AlertCircle className="h-6 w-6 text-amber-400" />
              <p className="text-xs text-slate-200">{mediaError}</p>
              {streamFormat === 'snapshot' && (
                <button
                  type="button"
                  onClick={() => {
                    setMediaError(null);
                    setRefreshNonce((n) => n + 1);
                  }}
                  className="mt-1 flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1 font-mono text-xs text-sky-200 hover:bg-sky-500/25"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> {t('camera.retrySnapshot')}
                </button>
              )}
            </div>
          )}

          {/* HUD Overlay */}
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-3.5 font-mono text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 rounded bg-slate-950/75 px-2 py-1 text-amber-300">
                <Radio className="h-3.5 w-3.5 animate-pulse text-rose-400" />
                {streamFormat === 'demo-synthetic'
                  ? t('camera.demoFeed')
                  : streamFormat === 'hls'
                    ? t('camera.liveHls')
                    : `${t('camera.snapshot')} (${refreshSeconds}s)`}{' '}
                // {String(meta.resolution ?? '1280x720')}
              </span>
              <span className="rounded bg-slate-950/75 px-2 py-1 text-slate-200">
                {hudTimestampLabel}
              </span>
            </div>

            <div className="flex items-center justify-between text-[10px] text-slate-300">
              <span className="rounded bg-slate-950/75 px-2 py-1">
                {formatCoordDecimal(coords[0] ?? 0, coords[1] ?? 0)}
              </span>
              <span className="rounded bg-slate-950/75 px-2 py-1">
                {t('camera.azimuth')} {azimuth}° // FOV {fov}°
              </span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-800 bg-slate-950 px-4 py-2.5 text-[11px] text-slate-400">
          <div className="flex items-center gap-2 truncate">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="truncate">
              {streamFormat === 'snapshot'
                ? t('camera.proxyHint')
                : streamFormat === 'hls'
                  ? t('camera.hlsHint')
                  : t('camera.demoHint')}
            </span>
            {sourcePageUrl && (
              <a
                href={sourcePageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex shrink-0 items-center gap-1 text-sky-400 hover:text-sky-300"
              >
                {t('camera.source')} <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {streamFormat === 'snapshot' && (
              <button
                type="button"
                aria-label={t('camera.refreshAria')}
                onClick={() => {
                  setMediaError(null);
                  setRefreshNonce((n) => n + 1);
                }}
                className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-200 hover:bg-slate-800"
              >
                <RefreshCw className="h-3 w-3" /> {t('camera.refresh')}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-slate-700 bg-slate-900 px-3 py-1 font-mono text-xs text-slate-200 hover:bg-slate-800"
            >
              {t('camera.close')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Accessible modal previewing a selected public camera feed.
 * Uses `key={entity.properties.id}` on its content component so switching cameras
 * immediately clears previous image/timestamp state.
 */
export function CameraFeedModal() {
  const entity = useWorkbenchStore((s) => s.cameraModalEntity);
  const openCameraModal = useWorkbenchStore((s) => s.openCameraModal);

  if (!entity) return null;

  return (
    <CameraFeedModalContent
      key={entity.properties.id}
      entity={entity}
      onClose={() => openCameraModal(null)}
    />
  );
}
