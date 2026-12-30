import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { waybackCatalogSchema, type WaybackCatalog } from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useT } from '../../i18n/useLocaleStore';
import { resolveApiBaseUrl } from '../../services/apiConfig';
import {
  attachBasemapReadiness,
  type BasemapReadinessHandle,
} from '../globe/tileReadiness';
import { useWaybackStore } from './useWaybackStore';

const ATTRIBUTION =
  'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const SOURCE_ID = 'wayback';
const CATALOG_TIMEOUT_MS = 10_000;

function imageryStyle(tileUrl: string): maplibregl.StyleSpecification {
  return {
    version: 8,
    sources: {
      [SOURCE_ID]: {
        type: 'raster',
        tiles: [tileUrl],
        tileSize: 256,
        maxzoom: 19,
        attribution: ATTRIBUTION,
      },
    },
    layers: [{ id: SOURCE_ID, type: 'raster', source: SOURCE_ID }],
  };
}

const KEY_STEP = 2;
/** One alternation per second: well below any flashing hazard threshold. */
const BLINK_MS = 1000;
const MODE_LABEL_KEYS = {
  swipe: 'wayback.swipe',
  fade: 'wayback.fade',
  blink: 'wayback.blink',
} as const;

/** Mode selector with the control that belongs to each comparison mode. */
function CompareControls() {
  const { mode, opacity, blinkShowAfter, setMode, setOpacity, toggleBlink } =
    useWaybackStore();
  const [paused, setPaused] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  const t = useT();

  useEffect(() => {
    if (mode !== 'blink' || paused) return;
    const timer = window.setInterval(toggleBlink, BLINK_MS);
    return () => window.clearInterval(timer);
  }, [mode, paused, toggleBlink]);

  return (
    <div className="pointer-events-auto absolute left-1/2 top-20 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-950/90 p-1.5 font-mono text-xs text-slate-200">
      <div role="group" aria-label={t('wayback.modeGroupAria')} className="flex gap-1">
        {(['swipe', 'fade', 'blink'] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={mode === id}
            onClick={() => setMode(id)}
            className={`rounded px-2 py-0.5 ${mode === id ? 'bg-sky-500/25 text-sky-200' : 'text-slate-400'}`}
          >
            {t(MODE_LABEL_KEYS[id])}
          </button>
        ))}
      </div>
      {mode === 'fade' && (
        <input
          type="range"
          aria-label={t('wayback.opacityAria')}
          min={0}
          max={100}
          value={opacity}
          onChange={(e) => setOpacity(Number(e.target.value))}
          className="w-28"
        />
      )}
      {mode === 'blink' && (
        <>
          <button
            type="button"
            className="rounded border border-slate-700 px-2 py-0.5"
            onClick={() => setPaused(!paused)}
          >
            {paused ? t('wayback.play') : t('wayback.pause')}
          </button>
          {paused && (
            <button
              type="button"
              className="rounded border border-slate-700 px-2 py-0.5"
              onClick={toggleBlink}
            >
              {t('wayback.flip')}
            </button>
          )}
          <span aria-live="off">
            {blinkShowAfter ? t('wayback.right') : t('wayback.left')}
          </span>
        </>
      )}
    </div>
  );
}

/** Draggable and keyboard-operable divider between both maps. */
function SwipeHandle({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const t = useT();
  const set = (next: number) => onChange(Math.round(Math.min(100, Math.max(0, next))));

  const fromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const bounds = e.currentTarget.parentElement?.getBoundingClientRect();
    if (bounds && bounds.width > 0) {
      set(((e.clientX - bounds.left) / bounds.width) * 100);
    }
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={t('wayback.swipeAria')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      className="absolute inset-y-0 flex w-6 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center"
      style={{ left: `${value}%` }}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus();
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) fromPointer(e);
      }}
      onKeyDown={(e) => {
        const next = {
          ArrowLeft: value - KEY_STEP,
          ArrowRight: value + KEY_STEP,
          Home: 0,
          End: 100,
        }[e.key];
        if (next === undefined) return;
        e.preventDefault();
        set(next);
      }}
    >
      <span className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-400" />
      <span className="pointer-events-none z-10 rounded-full border border-sky-300 bg-slate-950 px-1.5 py-1 font-mono text-xs text-sky-200">
        ⇆
      </span>
    </div>
  );
}

/** Two synchronised maps, the upper one clipped at the swipe position. */
function SwipeMaps({
  beforeUrl,
  afterUrl,
  swipe,
  onSwipe,
}: {
  beforeUrl: string;
  afterUrl: string;
  swipe: number;
  onSwipe: (value: number) => void;
}) {
  const mode = useWaybackStore((s) => s.mode);
  const opacity = useWaybackStore((s) => s.opacity);
  const blinkShowAfter = useWaybackStore((s) => s.blinkShowAfter);
  // The upper map stays mounted and interactive in every mode.
  const afterStyle =
    mode === 'swipe'
      ? { clipPath: `inset(0 0 0 ${swipe}%)` }
      : { opacity: mode === 'fade' ? opacity / 100 : blinkShowAfter ? 1 : 0 };
  const beforeRef = useRef<HTMLDivElement | null>(null);
  const afterRef = useRef<HTMLDivElement | null>(null);
  const mapsRef = useRef<maplibregl.Map[]>([]);
  const readinessRef = useRef<BasemapReadinessHandle[]>([]);
  const urlsRef = useRef([beforeUrl, afterUrl]);
  urlsRef.current = [beforeUrl, afterUrl];

  useEffect(() => {
    if (!beforeRef.current || !afterRef.current) return;
    const { cameraPose } = useWorkbenchStore.getState();
    const containers = [beforeRef.current, afterRef.current];
    const maps = containers.map(
      (container, i) =>
        new maplibregl.Map({
          container,
          style: imageryStyle(urlsRef.current[i] ?? ''),
          center: [cameraPose.lon, cameraPose.lat],
          zoom: cameraPose.zoom,
          maxPitch: 0,
          dragRotate: false,
          // Credited outside the panes, which fade, blink and clip.
          attributionControl: false,
          canvasContextAttributes: { preserveDrawingBuffer: true },
        }),
    );
    mapsRef.current = maps;
    readinessRef.current = maps.map((map, i) =>
      attachBasemapReadiness(map, SOURCE_ID, containers[i] ?? null),
    );

    let syncing = false;
    let moved = false;
    for (const source of maps) {
      source.on('move', () => {
        if (syncing) return;
        syncing = true;
        moved = true;
        for (const other of maps) {
          if (other !== source) {
            other.jumpTo({ center: source.getCenter(), zoom: source.getZoom() });
          }
        }
        syncing = false;
      });
      source.on('moveend', () => {
        // `jumpTo` on the peer map fires its own `moveend` synchronously.
        if (syncing) return;
        const center = source.getCenter().wrap();
        const state = useWorkbenchStore.getState();
        // Pitch and bearing belong to the 3D globe and are preserved.
        state.setCameraPose({
          ...state.cameraPose,
          lon: Number(center.lng.toFixed(4)),
          lat: Number(center.lat.toFixed(4)),
          zoom: Number(source.getZoom().toFixed(2)),
        });
      });
    }

    // Search results and waypoints move both panes (the sync handlers mirror one map).
    const unsubFlyTo = useWorkbenchStore.subscribe((state, prev) => {
      const req = state.flyToRequest;
      if (req && req !== prev.flyToRequest) {
        maps[0]?.jumpTo({
          center: [req.lon, req.lat],
          ...(req.zoom !== undefined ? { zoom: req.zoom } : {}),
        });
      }
    });

    return () => {
      unsubFlyTo();
      for (const handle of readinessRef.current) handle.dispose();
      readinessRef.current = [];
      for (const map of maps) map.remove();
      mapsRef.current = [];
      if (moved) {
        const { cameraPose: pose, requestFlyTo } = useWorkbenchStore.getState();
        requestFlyTo({ lon: pose.lon, lat: pose.lat, zoom: pose.zoom });
      }
    };
  }, []);

  const pendingRef = useRef(new WeakSet<maplibregl.Map>());

  useEffect(() => {
    mapsRef.current.forEach((map, i) => {
      const apply = () => {
        const source = map.getSource(SOURCE_ID) as
          maplibregl.RasterTileSource | undefined;
        if (source) {
          readinessRef.current[i]?.reset();
          source.setTiles([urlsRef.current[i] ?? '']);
        }
      };
      if (map.getSource(SOURCE_ID)) {
        apply();
      } else if (!pendingRef.current.has(map)) {
        // Style not ready yet: apply the latest selection once it is.
        pendingRef.current.add(map);
        map.once('style.load', apply);
      }
    });
  }, [beforeUrl, afterUrl]);

  // MapLibre forces `position: relative` on its container, hence the wrappers.
  return (
    <>
      <div className="absolute inset-0">
        <div
          ref={beforeRef}
          className="h-full w-full"
          data-testid="wayback-before"
          data-tiles-loaded="false"
        />
      </div>
      <div className="absolute inset-0" style={afterStyle}>
        <div
          ref={afterRef}
          className="h-full w-full"
          data-testid="wayback-after"
          data-tiles-loaded="false"
        />
      </div>
      {mode === 'swipe' && <SwipeHandle value={swipe} onChange={onSwipe} />}
      <p
        data-testid="wayback-attribution"
        className="pointer-events-none absolute bottom-1 right-1 max-w-[34%] rounded bg-slate-950/80 px-1.5 py-0.5 text-right font-mono text-[10px] leading-tight text-slate-300"
      >
        {ATTRIBUTION}
      </p>
    </>
  );
}

/** Split-screen comparison of two Esri World Imagery Wayback releases. */
export function WaybackComparator() {
  const [catalog, setCatalog] = useState<WaybackCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const beforeReleaseNum = useWaybackStore((s) => s.beforeReleaseNum);
  const afterReleaseNum = useWaybackStore((s) => s.afterReleaseNum);
  const swipe = useWaybackStore((s) => s.swipe);
  const setPicked = useWaybackStore((s) => s.setPicked);
  const setSwipe = useWaybackStore((s) => s.setSwipe);
  const setResolvedDates = useWaybackStore((s) => s.setResolvedDates);
  const t = useT();

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    const timer = window.setTimeout(() => {
      setError('request timed out');
      controller.abort();
    }, CATALOG_TIMEOUT_MS);
    fetch(`${resolveApiBaseUrl()}/api/wayback/releases`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setCatalog(waybackCatalogSchema.parse(await res.json()));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'network error');
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [attempt]);

  const releases = catalog?.releases ?? [];
  const after = releases.find((r) => r.releaseNum === afterReleaseNum) ?? releases[0];
  const before =
    releases.find((r) => r.releaseNum === beforeReleaseNum) ??
    releases[releases.length - 1];

  const resolvedBeforeDate = before?.date ?? null;
  const resolvedAfterDate = after?.date ?? null;
  useEffect(() => {
    setResolvedDates(resolvedBeforeDate, resolvedAfterDate);
  }, [resolvedBeforeDate, resolvedAfterDate, setResolvedDates]);

  if (!before || !after) {
    return (
      <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-slate-950 text-xs text-slate-300">
        {error ? (
          <>
            <p role="alert">
              {t('wayback.loadError')} ({error}).
            </p>
            <button
              type="button"
              className="rounded border border-slate-700 px-3 py-1 font-mono"
              onClick={() => setAttempt((n) => n + 1)}
            >
              {t('wayback.retry')}
            </button>
          </>
        ) : (
          <p role="status">{t('wayback.loadingCatalog')}</p>
        )}
      </div>
    );
  }

  const selector = (side: 'before' | 'after', label: string, value: number) => (
    <label className="pointer-events-auto rounded-lg border border-slate-700 bg-slate-950/90 p-2 font-mono text-xs text-slate-200">
      {label}{' '}
      <select
        className="bg-slate-900"
        value={value}
        onChange={(e) => setPicked(side, Number(e.target.value))}
      >
        {releases.map((r) => (
          <option key={r.releaseNum} value={r.releaseNum}>
            {r.date}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section
      aria-label={t('wayback.aria')}
      className="absolute inset-0 z-20 bg-slate-950"
    >
      <SwipeMaps
        beforeUrl={before.tileUrlTemplate}
        afterUrl={after.tileUrlTemplate}
        swipe={swipe}
        onSwipe={setSwipe}
      />
      <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between">
        {selector('before', t('wayback.leftRelease'), before.releaseNum)}
        <p className="rounded bg-slate-950/90 px-2 py-1 text-center text-[10px] text-slate-400">
          {t('wayback.datesNote')}
          {catalog?.source === 'bundled' && (
            <span className="block text-amber-300">{t('wayback.offlineList')}</span>
          )}
        </p>
        {selector('after', t('wayback.rightRelease'), after.releaseNum)}
      </div>
      <CompareControls />
    </section>
  );
}
