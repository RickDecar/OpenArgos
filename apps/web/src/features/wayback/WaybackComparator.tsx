import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { waybackCatalogSchema, type WaybackCatalog } from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { resolveApiBaseUrl } from '../../services/apiConfig';

const ATTRIBUTION =
  'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const SOURCE_ID = 'wayback';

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

/** Two synchronised maps, the upper one clipped at the swipe position. */
function SwipeMaps({
  beforeUrl,
  afterUrl,
  swipe,
}: {
  beforeUrl: string;
  afterUrl: string;
  swipe: number;
}) {
  const beforeRef = useRef<HTMLDivElement | null>(null);
  const afterRef = useRef<HTMLDivElement | null>(null);
  const mapsRef = useRef<maplibregl.Map[]>([]);
  const urlsRef = useRef([beforeUrl, afterUrl]);
  urlsRef.current = [beforeUrl, afterUrl];

  useEffect(() => {
    if (!beforeRef.current || !afterRef.current) return;
    const { cameraPose } = useWorkbenchStore.getState();
    const maps = [beforeRef.current, afterRef.current].map(
      (container, i) =>
        new maplibregl.Map({
          container,
          style: imageryStyle(urlsRef.current[i] ?? ''),
          center: [cameraPose.lon, cameraPose.lat],
          zoom: cameraPose.zoom,
          maxPitch: 0,
          dragRotate: false,
          attributionControl: i === 1 ? { compact: true } : false,
        }),
    );
    mapsRef.current = maps;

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

    return () => {
      for (const map of maps) map.remove();
      mapsRef.current = [];
      if (moved) {
        const { cameraPose: pose, requestFlyTo } = useWorkbenchStore.getState();
        requestFlyTo({ lon: pose.lon, lat: pose.lat, zoom: pose.zoom });
      }
    };
  }, []);

  useEffect(() => {
    [beforeUrl, afterUrl].forEach((url, i) => {
      const source = mapsRef.current[i]?.getSource(SOURCE_ID) as
        maplibregl.RasterTileSource | undefined;
      source?.setTiles([url]);
    });
  }, [beforeUrl, afterUrl]);

  // MapLibre forces `position: relative` on its container, hence the wrappers.
  return (
    <>
      <div className="absolute inset-0">
        <div ref={beforeRef} className="h-full w-full" data-testid="wayback-before" />
      </div>
      <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${swipe}%)` }}>
        <div ref={afterRef} className="h-full w-full" data-testid="wayback-after" />
      </div>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-400"
        style={{ left: `${swipe}%` }}
      />
    </>
  );
}

/** Split-screen comparison of two Esri World Imagery Wayback releases. */
export function WaybackComparator() {
  const [catalog, setCatalog] = useState<WaybackCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<{ before?: number; after?: number }>({});
  const [swipe, setSwipe] = useState(50);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    fetch(`${resolveApiBaseUrl()}/api/wayback/releases`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setCatalog(waybackCatalogSchema.parse(await res.json()));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'network error');
      });
    return () => controller.abort();
  }, [attempt]);

  const releases = catalog?.releases ?? [];
  const after = releases.find((r) => r.releaseNum === picked.after) ?? releases[0];
  const before =
    releases.find((r) => r.releaseNum === picked.before) ?? releases[releases.length - 1];

  if (!before || !after) {
    return (
      <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-slate-950 text-xs text-slate-300">
        {error ? (
          <>
            <p role="alert">Could not load imagery releases ({error}).</p>
            <button
              type="button"
              className="rounded border border-slate-700 px-3 py-1 font-mono"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Retry
            </button>
          </>
        ) : (
          <p role="status">Loading imagery releases…</p>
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
        onChange={(e) => setPicked((p) => ({ ...p, [side]: Number(e.target.value) }))}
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
      aria-label="Wayback comparator"
      className="absolute inset-0 z-20 bg-slate-950"
    >
      <SwipeMaps
        beforeUrl={before.tileUrlTemplate}
        afterUrl={after.tileUrlTemplate}
        swipe={swipe}
      />
      <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between">
        {selector('before', 'Left release', before.releaseNum)}
        <p className="rounded bg-slate-950/90 px-2 py-1 text-center text-[10px] text-slate-400">
          Dates are release dates, not capture dates.
          {catalog?.source === 'bundled' && (
            <span className="block text-amber-300">Offline release list</span>
          )}
        </p>
        {selector('after', 'Right release', after.releaseNum)}
      </div>
      <input
        type="range"
        min={0}
        max={100}
        value={swipe}
        aria-label="Swipe position"
        className="absolute inset-x-[20%] bottom-10"
        onChange={(e) => setSwipe(Number(e.target.value))}
      />
    </section>
  );
}
