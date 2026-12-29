import {
  WAYBACK_TILE_PREFIX,
  hasTilePlaceholders,
  type WaybackCatalog,
  type WaybackRelease,
} from '@openargos/shared';

const CONFIG_URL =
  'https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const FETCH_TIMEOUT_MS = 8000;

/** Offline fallback: real release numbers, roughly one per year. */
const BUNDLED_RELEASES: ReadonlyArray<readonly [number, string]> = [
  [12718, '2026-12-17'],
  [48925, '2025-06-26'],
  [13968, '2024-03-28'],
  [57965, '2023-02-23'],
  [10321, '2022-03-16'],
  [15423, '2021-05-19'],
  [11135, '2020-06-10'],
  [16681, '2019-07-17'],
  [14426, '2018-09-26'],
  [5205, '2017-03-29'],
  [5097, '2016-07-20'],
  [10850, '2015-10-14'],
  [10, '2014-02-20'],
];

function bundledCatalog(): WaybackCatalog {
  return {
    source: 'bundled',
    releases: BUNDLED_RELEASES.map(([releaseNum, date]) => ({
      releaseNum,
      date,
      tileUrlTemplate: `${WAYBACK_TILE_PREFIX}arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/${releaseNum}/{z}/{y}/{x}`,
    })),
  };
}

/** Converts Esri's `waybackconfig.json` into releases sorted newest first, skipping bad entries. */
export function parseWaybackConfig(raw: unknown): WaybackRelease[] {
  if (!raw || typeof raw !== 'object') return [];
  const releases: WaybackRelease[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const releaseNum = Number(key);
    const entry = value as { itemTitle?: unknown; itemURL?: unknown } | null;
    const title = typeof entry?.itemTitle === 'string' ? entry.itemTitle : '';
    const url = typeof entry?.itemURL === 'string' ? entry.itemURL : '';
    const date = /\d{4}-\d{2}-\d{2}/.exec(title)?.[0];
    if (!Number.isInteger(releaseNum) || releaseNum <= 0 || !date) continue;
    if (!url.startsWith(WAYBACK_TILE_PREFIX)) continue;
    const tileUrlTemplate = url
      .replace('{level}', '{z}')
      .replace('{row}', '{y}')
      .replace('{col}', '{x}');
    if (!hasTilePlaceholders(tileUrlTemplate)) continue;
    releases.push({ releaseNum, date, tileUrlTemplate });
  }
  return releases.sort((a, b) => b.date.localeCompare(a.date));
}

export interface WaybackServiceOptions {
  demoMode: boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  onWarn?: (message: string) => void;
}

/**
 * Creates the Wayback release catalog service: cached, request-coalescing and
 * falling back to the bundled list in DEMO_MODE or when Esri is unreachable.
 */
export function createWaybackService(options: WaybackServiceOptions) {
  let cached: { catalog: WaybackCatalog; expiresAt: number } | null = null;
  let inFlight: Promise<WaybackCatalog> | null = null;

  async function load(): Promise<WaybackCatalog> {
    try {
      const fetchFn = options.fetchFn ?? fetch;
      const res = await fetchFn(CONFIG_URL, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const releases = parseWaybackConfig(await res.json());
      if (releases.length < 2) throw new Error('no usable releases in config');
      const catalog: WaybackCatalog = { source: 'live', releases };
      cached = { catalog, expiresAt: Date.now() + CACHE_TTL_MS };
      return catalog;
    } catch (err) {
      options.onWarn?.(
        `Wayback catalog unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      // Keep the last good list if there is one; otherwise use the bundled list.
      const catalog = cached?.catalog ?? bundledCatalog();
      cached = { catalog, expiresAt: Date.now() + RETRY_AFTER_FAILURE_MS };
      return catalog;
    }
  }

  return {
    async getCatalog(): Promise<WaybackCatalog> {
      if (options.demoMode) return bundledCatalog();
      if (cached && Date.now() < cached.expiresAt) return cached.catalog;
      inFlight ??= load().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
