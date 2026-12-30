import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  Globe2,
  History,
  Link2,
  Radio,
  Radar,
  Sun,
} from 'lucide-react';
import { useWorkbenchStore, type WorkbenchMode } from '../store/useWorkbenchStore';
import { TelemetryClient } from '../services/wsClient';
import { GlobeViewport } from '../features/globe/GlobeViewport';
import { CoordinateReadout } from '../features/globe/CoordinateReadout';
import { LayerPanel } from '../features/layers/LayerPanel';
import { EntityInspector } from '../features/inspector/EntityInspector';
import {
  buildCurrentPermalinkUrl,
  usePermalinkSync,
} from '../features/permalink/usePermalinkSync';
import { SearchBox } from '../features/search/SearchBox';
import { MeasureTool } from '../features/measure/MeasureTool';
import { AnnotationsTool } from '../features/annotations/AnnotationsTool';
import { startGeofenceWatcher } from '../features/annotations/geofenceWatcher';
import { LazyErrorBoundary } from './LazyErrorBoundary';

const CameraFeedModal = lazy(() =>
  import('../features/cameras/CameraFeedModal').then((m) => ({
    default: m.CameraFeedModal,
  })),
);
const ChronolocationPanel = lazy(() =>
  import('../features/chronolocation/ChronolocationPanel').then((m) => ({
    default: m.ChronolocationPanel,
  })),
);
const WaybackComparator = lazy(() =>
  import('../features/wayback/WaybackComparator').then((m) => ({
    default: m.WaybackComparator,
  })),
);

const MODES: Array<{
  id: WorkbenchMode;
  label: string;
  icon: typeof Globe2;
}> = [
  { id: 'globe', label: 'Live 3D Globe', icon: Globe2 },
  { id: 'chronolocation', label: 'Sun & Shadow', icon: Sun },
  { id: 'wayback', label: 'Wayback', icon: History },
];

function UtcClock() {
  const [utcTime, setUtcTime] = useState(() => new Date().toISOString().slice(11, 19));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setUtcTime(new Date().toISOString().slice(11, 19));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return <span className="hidden text-slate-300 xl:inline">{utcTime} UTC</span>;
}

/** Compact toolbar for URL permalink sharing, GeoJSON export, and PNG viewport capture. */
function WorkbenchActions() {
  const [feedback, setFeedback] = useState<string | null>(null);

  const flash = (msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => {
      setFeedback((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const handleCopyPermalink = async () => {
    const url = buildCurrentPermalinkUrl();
    window.history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      flash('Link copied');
    } catch {
      flash('URL updated');
    }
  };

  const handleExportGeoJson = async () => {
    try {
      const { downloadGeoJson } = await import('../features/export/exportGeoJson');
      const { featureCount } = await downloadGeoJson();
      flash(`GeoJSON (${featureCount})`);
    } catch {
      flash('Export failed');
    }
  };

  const handleSnapshot = async () => {
    try {
      const { downloadSnapshot } = await import('../features/export/exportSnapshot');
      const { mapAppearsEmpty } = await downloadSnapshot();
      flash(mapAppearsEmpty ? 'PNG saved (tiles still loading)' : 'PNG saved');
    } catch {
      flash('Capture unavailable');
    }
  };

  const btnCls =
    'flex items-center gap-1 rounded border border-slate-800 bg-slate-900/80 px-1.5 py-1 text-[10px] text-slate-300 transition hover:border-sky-500/50 hover:text-white sm:px-2';

  return (
    <div
      className="flex shrink-0 items-center gap-1"
      role="group"
      aria-label="Share and export"
    >
      <button
        type="button"
        aria-label="Copy shareable permalink"
        title="Copy shareable permalink"
        onClick={() => void handleCopyPermalink()}
        className={btnCls}
      >
        {feedback === 'Link copied' ? (
          <Check className="h-3 w-3 text-emerald-400" />
        ) : (
          <Link2 className="h-3 w-3 text-sky-400" />
        )}
        <span className="hidden md:inline">Link</span>
      </button>
      <button
        type="button"
        aria-label="Export GeoJSON"
        title="Export visible layers as GeoJSON"
        onClick={() => void handleExportGeoJson()}
        className={btnCls}
      >
        <Download className="h-3 w-3 text-sky-400" />
        <span className="hidden md:inline">GeoJSON</span>
      </button>
      <button
        type="button"
        aria-label="Capture PNG snapshot"
        title="Download PNG viewport snapshot"
        onClick={() => void handleSnapshot()}
        className={btnCls}
      >
        <Camera className="h-3 w-3 text-sky-400" />
        <span className="hidden md:inline">PNG</span>
      </button>
      {feedback && (
        <span
          role="status"
          className="hidden rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300 sm:inline"
        >
          {feedback}
        </span>
      )}
    </div>
  );
}

/** Root OpenArgos application shell (deliberately unsubscribed from high-frequency camera/telemetry slices). */
export function App() {
  const activeMode = useWorkbenchStore((s) => s.activeMode);
  const setActiveMode = useWorkbenchStore((s) => s.setActiveMode);
  const wsStatus = useWorkbenchStore((s) => s.wsStatus);
  const hasCameraModal = useWorkbenchStore((s) => s.cameraModalEntity !== null);
  const dataModeBadge = useWorkbenchStore((s) => {
    const demoCount = s.layers.filter((l) => l.health.status === 'demo').length;
    const liveCount = s.layers.filter(
      (l) => l.health.status === 'ok' || l.health.status === 'degraded',
    ).length;
    if (demoCount > 0 && liveCount > 0) return 'mixed' as const;
    if (s.demoMode || demoCount > 0) return 'demo' as const;
    return 'live' as const;
  });

  usePermalinkSync();

  useEffect(() => startGeofenceWatcher(), []);

  useEffect(() => {
    const client = new TelemetryClient();
    client.start();
    return () => client.dispose();
  }, []);

  const wsBadge =
    wsStatus === 'connected'
      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
      : wsStatus === 'connecting'
        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
        : 'border-rose-500/40 bg-rose-500/15 text-rose-300';

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#040811] text-slate-100">
      {/* Top Tactical Command Bar */}
      <header className="z-30 flex min-h-12 shrink-0 items-center justify-between gap-1.5 overflow-x-hidden border-b border-slate-800/90 bg-slate-950/95 px-2.5 backdrop-blur-md sm:gap-2 sm:px-4">
        {/* Brand */}
        <div className="flex min-w-0 shrink-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-sky-500/40 bg-sky-500/15">
            <Radar className="h-4 w-4 text-sky-400" />
          </div>
          <div className="hidden leading-tight sm:block">
            <span className="font-mono text-sm font-bold tracking-wider text-white">
              OPENARGOS
            </span>
            <span className="ml-2 hidden font-mono text-[10px] uppercase tracking-widest text-slate-400 xl:inline">
              OSINT Geospatial Workbench
            </span>
          </div>
        </div>

        {/* Mode Switcher */}
        <nav
          aria-label="Workbench modes"
          className="flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-800 bg-slate-900/80 p-1 sm:gap-1"
        >
          {MODES.map((m) => {
            const Icon = m.icon;
            const active = activeMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                aria-label={m.label}
                title={m.label}
                onClick={() => setActiveMode(m.id)}
                className={`flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-xs transition sm:px-2.5 ${
                  active
                    ? 'bg-sky-500/20 text-sky-300 shadow-inner'
                    : 'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden lg:inline">{m.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Export Actions, Live Status & Clock */}
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] sm:gap-2">
          <SearchBox />
          <WorkbenchActions />
          {dataModeBadge === 'mixed' && (
            <span
              title="Live OSINT layers active alongside simulated DEMO fallback layers"
              className="hidden rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] uppercase tracking-wider text-amber-300 sm:inline"
            >
              MIXED DATA
            </span>
          )}
          {dataModeBadge === 'demo' && (
            <span
              title="Simulated telemetry active"
              className="hidden rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] uppercase tracking-wider text-sky-300 sm:inline"
            >
              DEMO DATA
            </span>
          )}
          <span
            className={`flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wider sm:gap-1.5 sm:px-2 ${wsBadge}`}
          >
            <Radio className="h-3 w-3 shrink-0" />
            <span className="hidden sm:inline">
              {wsStatus === 'connected' ? 'LIVE WS' : wsStatus}
            </span>
          </span>
          <UtcClock />
        </div>
      </header>

      {/* Main Viewport Canvas */}
      <main className="relative flex-1 overflow-hidden">
        <GlobeViewport />

        {activeMode === 'globe' && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-start justify-between p-3">
            <LayerPanel />
            <EntityInspector />
          </div>
        )}

        {activeMode === 'chronolocation' && (
          <LazyErrorBoundary key="chrono" label="Sun & Shadow panel">
            <Suspense fallback={null}>
              <ChronolocationPanel />
            </Suspense>
          </LazyErrorBoundary>
        )}
        {activeMode === 'wayback' && (
          <LazyErrorBoundary key="wayback" label="Wayback comparator">
            <Suspense
              fallback={
                <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950 font-mono text-xs text-slate-300">
                  Loading Wayback comparator…
                </div>
              }
            >
              <WaybackComparator />
            </Suspense>
          </LazyErrorBoundary>
        )}

        {activeMode === 'globe' && <MeasureTool />}
        {activeMode === 'globe' && <AnnotationsTool />}

        <CoordinateReadout />
      </main>

      {hasCameraModal && (
        <LazyErrorBoundary key="cam-modal" label="camera player">
          <Suspense fallback={null}>
            <CameraFeedModal />
          </Suspense>
        </LazyErrorBoundary>
      )}
    </div>
  );
}
