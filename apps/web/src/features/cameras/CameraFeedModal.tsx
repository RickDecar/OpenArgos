import { useEffect, useRef, useState } from 'react';
import { Radio, ShieldCheck, Video, X } from 'lucide-react';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { formatCoordDecimal } from '../../lib/geoFormat';

/**
 * Accessible modal previewing a selected public camera feed.
 * Supports Escape dismissal and focus management; renders a synthetic HUD in DEMO_MODE.
 */
export function CameraFeedModal() {
  const entity = useWorkbenchStore((s) => s.cameraModalEntity);
  const openCameraModal = useWorkbenchStore((s) => s.openCameraModal);
  const [tick, setTick] = useState(0);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!entity) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        openCameraModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.clearInterval(id);
      previouslyFocused?.focus();
    };
  }, [entity, openCameraModal]);

  if (!entity) return null;

  const props = entity.properties;
  const meta = props.metadata;
  const coords = entity.geometry.type === 'Point' ? entity.geometry.coordinates : [0, 0];
  const utcNow = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const azimuth = Number(meta.azimuthDeg ?? 0);
  const fov = Number(meta.fovDeg ?? 80);

  return (
    <div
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
            aria-label="Close camera feed modal"
            onClick={() => openCameraModal(null)}
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Simulated Live Viewport (Offline-first DEMO_MODE; HLS.js/snapshot in M2) */}
        <div className="relative aspect-video w-full overflow-hidden bg-slate-900">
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
              <pattern id="scanlines" width="4" height="4" patternUnits="userSpaceOnUse">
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

          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-3.5 font-mono text-[11px]">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 rounded bg-slate-950/75 px-2 py-1 text-amber-300">
                <Radio className="h-3.5 w-3.5 animate-pulse text-rose-400" />
                DEMO SYNTHETIC FEED // {String(meta.resolution ?? '1920x1080')}
              </span>
              <span className="rounded bg-slate-950/75 px-2 py-1 text-slate-200">
                {utcNow}
              </span>
            </div>

            <div className="flex items-center justify-between text-[10px] text-slate-300">
              <span className="rounded bg-slate-950/75 px-2 py-1">
                {formatCoordDecimal(coords[0] ?? 0, coords[1] ?? 0)}
              </span>
              <span className="rounded bg-slate-950/75 px-2 py-1">
                AZIMUTH {azimuth}° // FOV {fov}°
              </span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950 px-4 py-2.5 text-[11px] text-slate-400">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            Public open feed slot — HLS.js & SSRF-guarded snapshot proxy arrive in
            Milestone 2.
          </span>
          <button
            type="button"
            onClick={() => openCameraModal(null)}
            className="rounded border border-slate-700 bg-slate-900 px-3 py-1 font-mono text-xs text-slate-200 hover:bg-slate-800"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
