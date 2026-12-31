# OpenArgos `v2.4.0`

**OpenArgos** is an open-source geospatial OSINT workbench in the browser. It unifies three core capabilities in a single tactical dark-mode interface:

1. **Live 3D Globe (Real-Time Telemetry):** Interactive MapLibre GL JS v5 3D globe with extruded 3D OpenStreetMap buildings, toggleable OSINT data layers with live counters and filters (ADS-B aviation, AIS maritime, public cameras, satellites, and the USGS Earthquakes reference plugin), entity inspection, and trajectory trails.
2. **Sun & Shadow Chronolocation:** Client-side astronomical engine (`suncalc`) to project solar azimuth, sunrise/sunset vectors, and geodesic shadows for configurable object heights with UTC date/time scrubbing and polar/horizon edge handling.
3. **Satellite Wayback Comparator:** Synchronized split-screen swipe viewer comparing historical Esri World Imagery Wayback releases over the active camera coordinates.

---

## Key Capabilities (v2.4.0)

- **Production TLS Stack (`docker-compose.prod.yml` + `deploy/Caddyfile`):** Ready-to-deploy Caddy v2 reverse proxy with automatic HTTPS (`OPENARGOS_SITE`), internal-only `api`/`web` container network isolation, strict HTTP security headers (HSTS, CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`), same-origin `/api/*` and `/ws` routing, and external `/api/metrics` protection.
- **Configurable BFF Rate Limiting & Diagnostics Metrics (`GET /api/metrics`):** Bounded per-IP sliding/fixed-window rate limiting (`RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `TRUST_PROXY` with anti-spoofing rightmost `X-Forwarded-For` handling and 10,000-bucket memory cap) plus zero-dependency Prometheus (`text/plain; version=0.0.4`) and JSON diagnostics metrics with optional constant-time Bearer token auth (`METRICS_TOKEN`).
- **Installable Offline-Ready PWA:** Standards-compliant `manifest.webmanifest`, 192px/512px PNG + SVG icons, static app-shell Service Worker (`sw.js`, never intercepting `/api/*`, `/ws`, or third-party tiles), and an honest `OFFLINE` / `SIN RED` status indicator in the command bar.

- **OpenStreetMap Submarine Cables Layer (`osm-submarine-cables`, ODbL 1.0):** Zero-key open infrastructure layer querying OpenStreetMap Overpass API on a polite 6-hour TTL with optional atomic disk cache (`OSM_CABLES_CACHE_PATH`), antimeridian-split `LineString`/`MultiLineString` rendering on the 3D globe, midpoint inspection, region/operator filters, and honest `[DEMO]` offline fixtures.
- **Full ES/EN Layer & Filter Localization:** Complete English/Spanish translations for all 8 built-in layer names, filter labels, placeholders, `<select>` options, category headers, and health badges, with transparent fallback to descriptor strings for third-party community plugins while keeping `DEMO`/`SIMULATED` and upstream attributions intact.

- **Local Analyst Layer Import, Saved Sessions & Investigation Bundles (`W` shortcut):** 100% browser-local GeoJSON, KML, and GPX import (real browser `DOMParser`, zero server uploads, 5 MB / 5,000 features / 50,000 vertices / nesting depth caps, XXE/XSS/prototype-pollution hardening), visually distinct map styling & `LOCAL IMPORT` inspector provenance (preserving `DEMO` provenance when re-importing simulated exports), named `localStorage` sessions with Merge/Replace/Cancel protection (no silent overwrites), and portable Zod-validated Investigation Bundles (`.json`).

- **Timeline & Playback:** Temporal window filter (`1h / 6h / 24h`) and trajectory playback bar (`T` shortcut) backed by a memory-bounded in-browser session history buffer (max 10,000 entities × 64 samples with `Float64Array` + `Uint8Array` gap flags, ~21.1 MB typed-array ceiling), antimeridian-safe interpolation that decouples real >15 min observation gaps from adaptive thinning (100% continuous across 1h/6h/24h while preserving recent density), honest real-data coverage & resolution readout, single-click return to `LIVE`, URL permalink persistence (`tw`, `tp`), and coherent GeoJSON/PNG playback stamps.

- **Optional 3D DEM Terrain:** Toggleable 3D relief powered by AWS Open Data Terrain Tiles / Mapzen Joerd (Terrarium encoding, zero API key, loaded only when enabled, persisted via `ter=1` in permalinks, with visible on-map and PNG attribution).
- **Dynamic Clustering:** Automatic GeoJSON marker clustering on dense feeds (`adsb-aviation`, `ais-maritime`, `usgs-earthquakes`, `nasa-eonet-events`) with click-to-expand zoom and a live `Clusters` toggle.
- **Keyboard Shortcuts & ES/EN Localization:** Press `/` to search, `M` for ruler, `A` for annotations, `1`/`2`/`3` to switch modes, `?` for shortcut help, `Esc` to close active panels/modals, plus instant English/Spanish switching.
- **Annotations & Areas of Interest:** Notes and polygons drawn on the globe, stored only in your browser (`localStorage`) and included in GeoJSON exports.
- **Client-side Geofencing:** Alerts when entities of the enabled, filtered layers enter or leave an area. Evaluated only while the tab is open; alerts from demo data are marked `SIMULATED`.
- **Wayback Fade & Blink:** Besides the swipe divider, cross-fade both releases or alternate them once per second (paused by default with reduced motion).
- **Aurora Forecast:** NOAA SWPC OVATION nowcast (public domain, no key), reduced to the strongest sample per grid cell; fictitious ovals in `DEMO_MODE`.
- **NASA Natural Events Layer (EONET v3):** Zero-key public global feed of active wildfires, volcanoes, severe storms, sea ice, and floods built on the Community Provider SDK (Point and Polygon centroid normalization, category/search filters, and honest `[DEMO]` offline fixtures).
- **Satellite Layer:** Positions propagated with SGP4 (`satellite.js`) from public CelesTrak GP elements (downloaded at most every two hours, with optional disk cache `CELESTRAK_CACHE_PATH`), with orbit filters and the ground track of the selected satellite fetched on demand. `DEMO_MODE` uses fictitious, clearly labelled objects.
- **Place & Coordinate Search:** Decimal and DMS coordinates are parsed offline in the browser; place names go through `GET /api/geocode` (OpenStreetMap Nominatim, cached and rate limited to 1 request/s). `DEMO_MODE` answers from a small offline catalog.
- **Geodesic Ruler (Permalinks & GeoJSON):** Multi-point great-circle distance (m / km / nm) with initial bearing per segment, persisted in URL permalinks (`m=`) and exported as RFC 7946 `LineString` GeoJSON.
- **WebSocket Compression & Container Helper:** `permessage-deflate` compression enabled on `/ws` snapshots, plus `pnpm docker:up` to auto-start Docker Desktop on Windows/macOS when stopped before launching `docker compose up --build`.

- **Zero-Key Offline-First DX (`DEMO_MODE=true`):** Runs locally with realistic simulated telemetry and bundled fallback catalogs out of the box—no API keys required.
- **Community Provider SDK & Reference Plugin:** Build new public OSINT layers with `createPollingProvider` (`@openargos/shared`) without touching the frontend. See [`docs/PROVIDERS.md`](./docs/PROVIDERS.md) and the built-in **USGS Earthquakes (24h)** reference plugin.
- **Shareable URL Permalinks:** Zod-validated, debounced URL state capturing camera pose, projection, 3D buildings, active tool mode, layer toggles and filters, chronolocation target/time/height, and Wayback releases/swipe position. Corrupt or out-of-range query parameters are safely ignored.
- **GeoJSON & PNG Snapshot Export:** Download currently visible filtered entities (and active Sun & Shadow overlays) as attributed RFC 7946 GeoJSON with UTC timestamps, or capture a non-blank PNG viewport snapshot (supporting both 3D Globe and split-screen Wayback) stamped with UTC timestamp, coordinates, and legal attribution.

---

## Quick Start (Zero-Key Telemetry Demo)

> **Network note:** Telemetry feeds, entity inspection, and synthetic camera previews work 100% locally without internet access. The vector basemap tiles and 3D OSM buildings stream from public [OpenFreeMap](https://openfreemap.org/) endpoints (no token required); when offline, the globe gracefully degrades to a dark tactical background canvas while keeping all telemetry layers and Sun & Shadow overlays interactive.

To customize ports or settings, copy `.env.example` to `.env` in the repository root (both `apps/api` and `apps/web` automatically read the root `.env`).

```bash
# 1. Install dependencies
pnpm install

# 2. Start BFF API + Web client concurrently
pnpm dev
```

- **Web Workbench:** http://localhost:5173
- **BFF API & Health:** http://localhost:4000/api/health
- **Wayback Catalog API:** http://localhost:4000/api/wayback/releases
- **WebSocket Stream:** `ws://localhost:4000/ws`

### Useful Commands

```bash
pnpm format:check   # Prettier style check
pnpm lint           # ESLint flat config checks
pnpm typecheck      # Strict TypeScript check across all workspaces
pnpm test           # Vitest unit & integration tests (offline)
pnpm build          # Production build (shared -> api -> web)
pnpm clean          # Remove all dist/ artifacts
pnpm docker:up      # Auto-start Docker Desktop (Win/macOS) if stopped and run docker compose up --build
docker compose up --build
```

### Published Container Images (GHCR)

Tagging a release (`vX.Y.Z`) automatically triggers `.github/workflows/release.yml` to verify the codebase and publish images to GitHub Container Registry:

- `ghcr.io/rickdecar/openargos-api:vX.Y.Z` (and `:latest` for stable releases)
- `ghcr.io/rickdecar/openargos-web:vX.Y.Z` (and `:latest` for stable releases)

Quick local run from published images (`DEMO_MODE=true` by default):

```bash
docker run -d --name openargos-api -p 4000:4000 ghcr.io/rickdecar/openargos-api:latest
docker run -d --name openargos-web -p 5173:8080 ghcr.io/rickdecar/openargos-web:latest
```

> **Build-time API URLs:** `apps/web/Dockerfile` bakes `VITE_API_URL` (`http://localhost:4000`) and `VITE_WS_URL` (`ws://localhost:4000/ws`) into the static Vite bundle at build time. The prebuilt GHCR web image targets `localhost:4000`; to deploy behind another hostname or domain, rebuild `apps/web/Dockerfile` with `--build-arg VITE_API_URL=/ --build-arg VITE_WS_URL=/ws` (same-origin reverse proxy) or use `docker-compose.prod.yml`.

### Production TLS Deployment & Observability

```bash
OPENARGOS_SITE=osint.example.com CORS_ORIGIN=https://osint.example.com \
  docker compose -f docker-compose.prod.yml up -d --build
```

- **TLS & Security Headers:** `deploy/Caddyfile` provisions automatic HTTPS (or local self-signed TLS for `localhost`), proxies `/api/*` and `/ws` to the internal `api:4000` container, and enforces HSTS, CSP, `X-Frame-Options: DENY`, and `X-Content-Type-Options: nosniff`.
- **Rate Limiting:** Configurable per-IP HTTP rate limiting (`RATE_LIMIT_MAX=240`, `RATE_LIMIT_WINDOW_MS=60000`, `TRUST_PROXY=true` reading the rightmost proxy-appended `X-Forwarded-For` hop) plus per-IP WebSocket connection and message caps.
- **Metrics Security Notice:** `GET /api/metrics` exposes Prometheus (`text/plain; version=0.0.4`) and JSON (`?format=json`) diagnostics with zero secrets or PII. `deploy/Caddyfile` blocks `/api/metrics` externally (`403`) so metrics are scraped only inside the Docker network (`http://api:4000/api/metrics`). When running the development `docker-compose.yml` (which publishes port `4000` to the host) with `METRICS_TOKEN` empty, `/api/metrics` is directly reachable on port `4000` — set `METRICS_TOKEN=<secret>` or `METRICS_ENABLED=false` if exposing port `4000` outside localhost.

---

## Architecture

```text
OpenArgos/
├── apps/
│   ├── web/        # React 19 + TypeScript + Vite + Tailwind + MapLibre GL JS v5 + Zustand
│   └── api/        # Hono BFF (CORS, TTL cache, provider registry, SSRF guard, WebSocket hub)
├── packages/
│   └── shared/     # Zod schemas, GeoJSON entity types, DataLayerProvider contract & SDK, permalinks
├── docs/
│   └── PROVIDERS.md # Community Provider SDK & plugin authoring guide
└── CHANGELOG.md
```

Every data source implements the decoupled `DataLayerProvider` interface in `packages/shared`, making it straightforward for contributors to add new open layers (TLE satellites, USGS earthquakes, NASA FIRMS fires, submarine cables, etc.). See [`CLAUDE.md`](./CLAUDE.md) for engineering conventions and [`docs/PROVIDERS.md`](./docs/PROVIDERS.md) for the SDK tutorial.

---

## End-to-end tests

The suite in `e2e/` drives the production build against the BFF in `DEMO_MODE`. Every external request (basemap, imagery, elevation) is answered locally, so it runs offline.

```bash
pnpm exec playwright install chromium   # once
pnpm test:e2e                           # build, start both servers, run
```

Ports 4000 and 5173 must be free (stop `pnpm dev` first). Rendering uses software WebGL, as in CI; set `E2E_GPU=1` to use the local GPU, which is much faster on modest machines. After a failed CI run, the report and traces are attached as the `playwright-report` artifact. `pnpm test` remains the fast unit suite.

## Roadmap

- **Milestone 1 (Completed):** Monorepo scaffolding, MapLibre GL JS v5 dark 3D globe + 3D buildings, Hono BFF + WebSocket hub, `DataLayerProvider` architecture, realistic `DEMO_MODE=true` telemetry (ADS-B aviation, AIS maritime, public cameras), layer controls, and entity inspector.
- **Milestone 2 (Completed):** Live public OSINT feeds — ADSB.lol / OpenSky Network (BBOX queries, TTL caching, 429 backoff, live trail ring-buffer), AISStream WebSocket bridge (with `ShipStaticData` enrichment and honest DEMO fallback when no key is set), extensible public camera directory (`CAMERAS_CATALOG_PATH`), SSRF-guarded BFF media proxy, and HLS.js / snapshot modal player.
- **Milestone 3 (Completed):** Sun & Shadow chronolocation (`suncalc`, pinnable target, UTC date/time scrubbing, shadow and sunrise/sunset azimuth overlays, flat-ground estimate) and Esri World Imagery Wayback swipe comparator with a cached release catalog (`GET /api/wayback/releases`, bundled fallback in `DEMO_MODE`).
- **Milestone 4 (Completed — v1.0.0):** Community Provider SDK (`createPollingProvider`) & USGS Earthquakes reference plugin, Zod-validated URL permalinks, GeoJSON & non-blank PNG snapshot export, lazy route/vendor code-splitting performance hardening, CI/CD Docker build verification, and v1.0.0 release.
- **Milestone 5 (v1.1.0):** Satellite layer (CelesTrak GP + SGP4), place/coordinate search, geodesic ruler, and layer filters in URL permalinks.
- **Milestone 6 (v1.2.0):** Smaller satellite updates: tracks are served per selected entity.
- **Milestone 7 (v1.3.0):** NASA EONET natural events layer (`nasa-eonet-events`), geodesic ruler persistence in URL permalinks and GeoJSON export, WebSocket `permessage-deflate` compression, optional CelesTrak GP disk cache (`CELESTRAK_CACHE_PATH`), and cross-platform `pnpm docker:up` auto-start helper.
- **Milestone 8 (v1.4.0):** Satellite 48h expiration snapshot cleanup (`StaleDataExpiredError`), geodesic ruler 24-point limit indicator, Node 24-native GitHub Actions CI, and tag-triggered GHCR container publishing (`release.yml`).
- **Milestone 9 (v1.5.0 / v1.5.1):** Analyst annotations & Areas of Interest (AOI), client-side geofencing alerts, Wayback _Fade_/_Blink_ modes, and the NOAA aurora forecast layer.
- **Milestone 10 (v1.6.0):** Optional open 3D DEM terrain (AWS Terrarium), dynamic clustering for dense live feeds, keyboard shortcuts + help dialog, and ES/EN localization.
- **Milestone 11 (v2.0.0):** Playwright end-to-end suite (`pnpm test:e2e`) running in GitHub Actions CI.
- **Milestone 12.1 (v2.1.0):** Timeline & Playback — temporal window filter (`1h / 6h / 24h`), trajectory playback scrubber with bounded client history, antimeridian/gap-safe interpolation, honest coverage readout, and coherent permalink/GeoJSON/PNG playback support.
- **Milestone 12.2 (v2.2.0):** Analyst Layer Import & Saved Sessions — 100% browser-local GeoJSON / KML / GPX import (real `DOMParser`, vertex/depth/XXE/prototype-pollution limits, zero network uploads), visually distinct local layer provenance in map/inspector/GeoJSON/PNG (preserving `DEMO` provenance), named `localStorage` sessions with Merge/Replace protection, and portable Investigation Bundle export/re-import.
- **Milestone 12.3 (v2.3.0):** OpenStreetMap ODbL Submarine Cables Layer & Full Layer i18n — zero-key `osm-submarine-cables` open infrastructure provider (Overpass API, 6-hour TTL, optional disk cache, dynamic `LineString`/`MultiLineString` globe rendering, honest `[DEMO]` fixtures) plus complete ES/EN localization for all built-in layer names, filters, options, and categories.
- **Milestone 12.4 (v2.4.0 — Closing Milestone):** Production Hardening, Observability & PWA — `docker-compose.prod.yml` with Caddy automatic TLS reverse proxy (`deploy/Caddyfile`), configurable memory-bounded BFF rate limiting (`RATE_LIMIT_MAX`, `TRUST_PROXY`), Prometheus/JSON diagnostics endpoint (`GET /api/metrics`, optional `METRICS_TOKEN`), and installable offline-ready PWA (`manifest.webmanifest`, `sw.js`, offline indicator).

---

## Ethical & Legal Use

OpenArgos is strictly built for **open-source intelligence (OSINT), journalism, academic research, disaster response, maritime/aviation awareness, and education** using **publicly accessible, openly licensed data feeds**.

- **Public & Open Data Only:** OpenArgos does not include, endorse, or support scrapers that bypass authentication, paywalls, rate limits, or access controls.
- **No PII Harvesting / No Stalking:** Do not use this software to track private individuals, harass people, or violate privacy and data protection laws (such as GDPR or local telecommunications/surveillance regulations).
- **Attribution & Upstream Terms:** Users and operators deploying OpenArgos with live feeds are responsible for complying with the Terms of Service and attribution requirements of each upstream data provider (OpenStreetMap/OpenFreeMap, AWS Open Data Terrain Tiles / Mapzen Joerd, OpenSky Network, ADSB.lol, AISStream, USGS Earthquake Hazards Program, NASA Earth Observatory EONET, CelesTrak, NOAA Space Weather Prediction Center, OpenStreetMap Nominatim, Esri World Imagery Wayback, and public webcam operators).
- **3D Terrain Attribution (AWS Open Data / Mapzen Joerd):** When 3D Terrain is enabled, elevation tiles are streamed from AWS Open Data Terrain Tiles (`elevation-tiles-prod.s3.amazonaws.com/terrarium/`). Attribution is required by upstream terrain providers — including Mapzen, ArcticDEM, Geoscience Australia, Austria, Canada, EU-DEM, ETOPO1, INEGI, LINZ, Kartverket, UK Environment Agency, and USGS. See the full required attribution text at [tilezen/joerd/docs/attribution.md](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

---

## Credits

OpenArgos was directed by **RickDecar** and built through an alternating dual-agent development and peer-audit workflow:

- **Gemini (Google Antigravity):** Lead developer on Milestones 1, 2, 4 (`v1.0.0`), 7 (`v1.3.0`), 8 (`v1.4.0`), 10 (`v1.6.0`), and 12.1–12.4 (`v2.1.0`–`v2.4.0`); independent auditor on Milestones 3, 5 (`v1.1.0`), 6 (`v1.2.0`), 9 (`v1.5.0`/`v1.5.1`), and 11 (`v2.0.0`).
- **Claude:** Lead developer on Milestones 3, 5 (`v1.1.0`), 6 (`v1.2.0`), 9 (`v1.5.0`/`v1.5.1`), and 11 (`v2.0.0`); independent auditor on Milestones 1, 2, 4 (`v1.0.0`), 7 (`v1.3.0`), 8 (`v1.4.0`), 10 (`v1.6.0`), and 12.1–12.4 (`v2.1.0`–`v2.4.0`).

---

## License

Released under the [MIT License](./LICENSE).
