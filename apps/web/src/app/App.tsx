import { useEffect, useState } from 'react';
import { Globe2, History, Radio, Radar, Sun } from 'lucide-react';
import { useWorkbenchStore, type WorkbenchMode } from '../store/useWorkbenchStore';
import { TelemetryClient } from '../services/wsClient';
import { GlobeViewport } from '../features/globe/GlobeViewport';
import { CoordinateReadout } from '../features/globe/CoordinateReadout';
import { LayerPanel } from '../features/layers/LayerPanel';
import { EntityInspector } from '../features/inspector/EntityInspector';
import { CameraFeedModal } from '../features/cameras/CameraFeedModal';
import { ModePlaceholderModal } from './ModePlaceholderModal';

const MODES: Array<{
  id: WorkbenchMode;
  label: string;
  icon: typeof Globe2;
  badge?: string;
}> = [
  { id: 'globe', label: 'Live 3D Globe', icon: Globe2 },
  { id: 'chronolocation', label: 'Sun & Shadow', icon: Sun, badge: 'M3' },
  { id: 'wayback', label: 'Wayback', icon: History, badge: 'M3' },
];

function UtcClock() {
  const [utcTime, setUtcTime] = useState(() => new Date().toISOString().slice(11, 19));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setUtcTime(new Date().toISOString().slice(11, 19));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return <span className="hidden text-slate-300 lg:inline">{utcTime} UTC</span>;
}

/** Root OpenArgos application shell (deliberately unsubscribed from high-frequency camera/telemetry slices). */
export function App() {
  const activeMode = useWorkbenchStore((s) => s.activeMode);
  const setActiveMode = useWorkbenchStore((s) => s.setActiveMode);
  const wsStatus = useWorkbenchStore((s) => s.wsStatus);
  const dataModeBadge = useWorkbenchStore((s) => {
    const demoCount = s.layers.filter((l) => l.health.status === 'demo').length;
    const liveCount = s.layers.filter(
      (l) => l.health.status === 'ok' || l.health.status === 'degraded',
    ).length;
    if (demoCount > 0 && liveCount > 0) return 'mixed' as const;
    if (s.demoMode || demoCount > 0) return 'demo' as const;
    return 'live' as const;
  });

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
      <header className="z-30 flex h-12 shrink-0 items-center justify-between border-b border-slate-800/90 bg-slate-950/95 px-4 backdrop-blur-md">
        {/* Brand */}
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-md border border-sky-500/40 bg-sky-500/15">
            <Radar className="h-4 w-4 text-sky-400" />
          </div>
          <div className="leading-tight">
            <span className="font-mono text-sm font-bold tracking-wider text-white">
              OPENARGOS
            </span>
            <span className="ml-2 hidden font-mono text-[10px] uppercase tracking-widest text-slate-400 md:inline">
              OSINT Geospatial Workbench
            </span>
          </div>
        </div>

        {/* Mode Switcher */}
        <nav
          aria-label="Workbench modes"
          className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 p-1"
        >
          {MODES.map((m) => {
            const Icon = m.icon;
            const active = activeMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setActiveMode(m.id)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-xs transition ${
                  active
                    ? 'bg-sky-500/20 text-sky-300 shadow-inner'
                    : 'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{m.label}</span>
                {m.badge && (
                  <span className="rounded bg-slate-800 px-1 py-0.2 text-[9px] text-slate-400">
                    {m.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Live Status & Clock */}
        <div className="flex items-center gap-2.5 font-mono text-[11px]">
          {dataModeBadge === 'mixed' && (
            <span
              title="Live OSINT layers active alongside simulated DEMO fallback layers"
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] uppercase tracking-wider text-amber-300"
            >
              MIXED DATA
            </span>
          )}
          {dataModeBadge === 'demo' && (
            <span
              title="Simulated telemetry active"
              className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] uppercase tracking-wider text-sky-300"
            >
              DEMO DATA
            </span>
          )}
          <span
            className={`flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10px] uppercase tracking-wider ${wsBadge}`}
          >
            <Radio className="h-3 w-3" />
            {wsStatus === 'connected' ? 'LIVE WS' : wsStatus}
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

        {activeMode !== 'globe' && <ModePlaceholderModal mode={activeMode} />}

        <CoordinateReadout />
      </main>

      <CameraFeedModal />
    </div>
  );
}
