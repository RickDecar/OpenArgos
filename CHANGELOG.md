# Changelog

All notable changes to **OpenArgos** are documented in this file.

## [2.4.0] - 2026-12-31

### Added

- **Production TLS Stack (`docker-compose.prod.yml`, `deploy/Caddyfile`, `apps/web/nginx.conf`):** Automatic HTTPS via Caddy v2 (`OPENARGOS_SITE`), internal Docker network isolating `api` and `web` from direct host exposure, strict security headers (HSTS, CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`), persistent cache volume for CelesTrak and OSM cables, same-origin `VITE_API_URL=/` and `VITE_WS_URL=/ws` routing, and external `/api/metrics` blocking by default.
- **Configurable BFF Rate Limiting (`apps/api/src/middleware/rateLimit.ts`):** Memory-bounded per-IP fixed-window rate limiter (`RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `TRUST_PROXY`, max 10,000 IP buckets) with `X-RateLimit-*` and `Retry-After` headers, anti-spoofing proxy IP resolution, and health/metrics exemptions.
- **Diagnostics & Metrics Endpoint (`GET /api/metrics`):** Zero-dependency Prometheus text exposition (`0.0.4`) and JSON diagnostics (`Accept: application/json` or `?format=json`) reporting uptime, HTTP status class & 429 counters, connected WebSocket clients, per-provider health/entity counts, cache sizes, and RSS/heap memory, with `METRICS_ENABLED` toggle and constant-time `METRICS_TOKEN` Bearer auth.
- **Installable Offline-Ready PWA (`manifest.webmanifest`, `sw.js`, PNG icons, `registerSw.ts`):** Standards-compliant web app manifest with 192px/512px PNG & SVG icons, static app-shell Service Worker (strictly excluding `/api/*`, `/ws`, and external tile origins), and an honest `OFFLINE` / `SIN RED` status badge in the top bar.

### Changed

- **Overpass persistent-error backoff (`osm-submarine-cables`):** Persistent non-429 failures now apply exponential backoff capped at 30 minutes instead of retrying every 60 seconds indefinitely.

## [2.3.0] - 2026-12-30

### Added

- **OpenStreetMap Submarine Cables Layer (`osm-submarine-cables`, ODbL 1.0):** Zero-key open infrastructure provider built on `createPollingProvider` querying OpenStreetMap Overpass API on a polite 6-hour TTL (`User-Agent: OpenArgos/2.3`, 6 MB response cap, 250 cable cap, 200 vertex/cable decimation, optional atomic disk cache via `OSM_CABLES_CACHE_PATH`, and antimeridian splitting into RFC 7946 `MultiLineString`), with honest `[DEMO]` offline fixtures.
- **Generic `LineString` / `MultiLineString` Dynamic Layer Rendering:** `GlobeViewport` now automatically renders clickable dynamic line layers for any linear OSINT provider without hardcoded IDs, highlights selected lines cleanly, and computes line midpoints in `EntityInspector`.
- **Full ES/EN Layer & Filter Localization (`layerI18n.ts`):** Deterministic English/Spanish translations for all 8 built-in layers, filter labels, placeholders, `<select>` options, category headers, and status badges with transparent fallback for unknown community plugins.

## [2.2.0] - 2026-12-30

### Added

- **Local Analyst Layer Import (`WorkspacePanel`, `W` shortcut):** 100% browser-local GeoJSON, KML, and GPX import using real browser `DOMParser` (zero server uploads, zero regex XML parsing) with strict 5 MB file, 5,000-feature, 50,000-vertex, and nesting-depth caps, XXE (`DOCTYPE`/`ENTITY`) and prototype-pollution (`__proto__`/`constructor`/`prototype`) rejection, and plain-text XSS sanitization.
- **Distinct Local Provenance & DEMO Preservation:** Local imported layers render with distinct dashed outlines, hollow ring markers, and `[LOCAL]` / `[LOCAL · DEMO]` labels, open a dedicated `LOCAL IMPORT` view in `EntityInspector` (never mixed with live telemetry gauges), are explicitly credited in GeoJSON exports and PNG snapshots, and preserve `DEMO` / `simulated` provenance when re-importing simulated OpenArgos exports or bundles.
- **Saved Workspace Sessions & Investigation Bundles:** Named `localStorage` sessions (`openargos.sessions.v1`, Zod-validated on load with corrupt-entry recovery and storage-quota fallback) plus portable Investigation Bundle (`.json`) export and atomic re-import, with inline Merge / Replace / Cancel confirmation whenever active annotations, ruler points, or local layers exist (zero silent overwrites).

## [2.1.0] - 2026-12-30

### Added

- **Timeline & Playback (`TimelineBar`, `T` shortcut):** Temporal window presets (`1h / 6h / 24h`), UTC playback scrubber, step/play/speed controls, single-click return to `LIVE`, and honest real-data coverage readout (tracks & events) with explicit `DEMO` and `PLAYBACK` markings.
- **Memory-bounded client history & safe interpolation (`@openargos/shared`):** Packed `Float64Array` + `Uint8Array` `ClientHistoryBuffer` (max 10,000 entities × 64 samples, ~21.1 MB typed-array ceiling, 24h retention with age-weighted thinning and O(1) bounds), chronological insertion for on-demand SGP4 tracks, archived entity reconstruction for vanished live targets, shortest-arc antimeridian interpolation, strict 15-minute observation-gap break (decoupled from thinning), window-trimmed trails, and zero extrapolation.
- **Full subsystem coherence:** Filters, clusters, `LayerPanel` counters, `EntityInspector` (with interpolated position and satellite GP element epoch age), URL permalinks (`tw`, `tp`), GeoJSON exports (`metadata.timeline`), and PNG snapshots reflect the active playback UTC instant while geofencing stays strictly live (zero alerts from past positions).

## [2.0.0] - 2026-12-30

### Added

- **End-to-end suite (`pnpm test:e2e`):** Playwright tests for boot, layers, clustering, modes, search, measure, annotations, shortcuts, language, camera feed, exports and responsive layout, with all external requests stubbed.
- **CI job** running the suite, uploading the report and traces only on failure.

### Fixed

- The basemap credit is no longer covered by the coordinate readout or the terrain chip.
- Long URLs and the status line wrap in narrow PNG snapshots.
- Unit tests that query the full panel no longer time out on slow machines.

## [1.6.0] - 2026-12-30

### Added

- **Optional 3D DEM Terrain:** On-demand MapLibre 3D elevation backed by AWS Open Data Terrain Tiles / Mapzen Joerd (Terrarium encoding, zero API key, graceful offline fallback), controlled from `LayerPanel`, persisted in URL permalinks (`ter=1`), and credited with Mapzen Joerd attribution on the live map and in PNG snapshot footers when active.
- **Dynamic Clustering for Dense Feeds:** Native MapLibre GeoJSON clustering (`clusterMaxZoom: 9`, click-to-expand via `getClusterExpansionZoom`) enabled for `adsb-aviation`, `ais-maritime`, `usgs-earthquakes`, and `nasa-eonet-events`, with a live `Clusters` toggle in `LayerPanel` and leak-free listener teardown.
- **Keyboard Shortcuts & Help Modal:** Global shortcuts (`/` search, `M` geodesic ruler, `A` annotations, `1`/`2`/`3` modes, `?` lazy-loaded help dialog, `Escape` prioritized dismiss) that safely ignore typing inside form inputs.
- **ES / EN UI Localization:** Lightweight English/Spanish toggle in the command bar persisted in `localStorage` (`openargos.locale.v1`), keeping `document.documentElement.lang` in sync.

## [1.5.1] - 2026-12-30

### Fixed

- The Esri imagery attribution stays visible in every Wayback comparison mode, including fade, blink and a fully swiped divider.
- Areas enclosing no surface can no longer be saved, and previously stored ones are left out of GeoJSON exports.
- An unfinished drawing and its crosshair cursor are dropped when leaving the globe.
- The panel explains the 100 annotation limit instead of ignoring new saves.

## [1.5.0] - 2026-12-30

### Added

- **Annotations and areas of interest:** notes and polygons stored in `localStorage` (validated on load), listed with go-to and delete, and exported as GeoJSON (RFC 7946 winding and antimeridian cut).
- **Geofencing alerts:** client-side enter/exit alerts per area over enabled, filtered layers, with a silent baseline when areas, filters or layers change.
- **Wayback fade and blink modes:** selectable comparison modes, persisted in permalinks (`wm`, `wo`) and honoured by PNG snapshots.
- **Aurora layer (`noaa-aurora`):** NOAA SWPC OVATION nowcast aggregated per grid cell; observations older than three hours are cleared, and `DEMO_MODE` uses labelled fixtures.

## [1.4.0] - 2026-12-30

### Changed

- **Satellite 48h expiration cleanup:** Added `StaleDataExpiredError` in `@openargos/shared` so `createPollingProvider` clears cached snapshots and transitions to `offline` (0 entities across REST and WebSocket subscribers) when CelesTrak GP elements exceed 48 hours without a successful refresh, preventing frozen satellite positions.
- **Geodesic ruler point limit feedback:** `MeasureTool` now shows an accessible status notice (`Max 24 points reached · undo or clear`) when the permalink-aligned 24-point limit is reached.
- **CI/CD modernization & GHCR release workflow:** Upgraded GitHub Actions in `.github/workflows/ci.yml` to Node 24-native major releases with least-privilege permissions, and added `.github/workflows/release.yml` to publish `openargos-api` and `openargos-web` images to GitHub Container Registry (`ghcr.io`) on `v*` tags.

## [1.3.0] - 2026-12-30

### Added

- **NASA Natural Events layer (`nasa-eonet-events`):** Zero-key community provider built on `createPollingProvider` streaming active global wildfires, volcanoes, severe storms, sea/lake ice, and floods from NASA EONET v3 (supporting Point and Polygon centroid geometries, event type/search filters, and honest `[DEMO]` offline fixtures).
- **Geodesic ruler in URL permalinks & GeoJSON export:** Active ruler waypoints persist in validated, size-capped `m=` URL parameters (max 24 points) and export as RFC 7946 `LineString` GeoJSON features with total distance (`m`/`km`/`nm`) and per-segment bearings while preserving honest `demo`/`mixed`/`live` telemetry `dataMode`.
- **WebSocket `permessage-deflate` compression:** Enabled by default on `/ws` (`threshold: 1024`, no context takeover) to reduce real-time snapshot bandwidth while preserving `maxPayload` limits.
- **Optional CelesTrak GP disk cache (`CELESTRAK_CACHE_PATH`):** Atomically persists downloaded OMM elements across API restarts within the 2-hour CelesTrak TTL (disabled by default; ignored in `DEMO_MODE`).
- **Cross-platform `pnpm docker:up` helper (`scripts/docker-up.mjs`):** Checks `docker info`, launches Docker Desktop automatically on Windows/macOS when stopped, waits for readiness, and runs `docker compose up --build`.

## [1.2.0] - 2026-12-30

### Changed

- **Smaller satellite updates:** periodic snapshots no longer carry ground tracks. The track of the selected satellite is fetched from `GET /api/layers/:layerId/entities/:entityId`, so GeoJSON exports include a satellite track only for the selected one.

## [1.1.0] - 2026-12-30

### Added

- **Satellite layer (`celestrak-satellites`):** SGP4 propagation of public CelesTrak GP elements (groups `stations`, `visual`, `gps-ops`, `geo`), LEO/MEO/GEO/HEO classification, name/NORAD, orbit and altitude filters, and a 45-minute track. Elements are refreshed every two hours; `DEMO_MODE` uses fictitious objects labelled `[DEMO]` with no network access.
- **Search:** Offline coordinate parser (decimal and basic DMS) and `GET /api/geocode` backed by Nominatim with cache, 1 request/s queue, timeout and offline demo catalog.
- **Geodesic ruler:** Great-circle segments with distance and initial bearing, undo and clear.
- **Permalinks:** Active layer filters are encoded as validated, size-capped `f` parameters.

### Fixed

- Selected tracks crossing the antimeridian no longer draw a line across the whole map.

## [1.0.0] - 2026-12-29

### Added

- **Community Provider SDK (`@openargos/shared`):** Added `createPollingProvider`, `createPointEntityFeature`, and `validateEntityCollection` so contributors can build new public OSINT layers with built-in Zod validation, TTL caching, graceful upstream degradation, declarative filters, and offline demo support.
- **USGS Earthquakes (24h) Reference Plugin (`apps/api`):** Zero-key public seismic layer built on the Provider SDK, registered in `providers/registry.ts`, with recorded fixture tests, malformed payload handling, magnitude/tsunami/region filters, and offline demo fixtures.
- **Contributor Guide:** Added [`docs/PROVIDERS.md`](./docs/PROVIDERS.md).
- **Zod-Validated URL Permalinks (`apps/web`, `@openargos/shared`):** Shareable URL query state encoding camera pose, projection, 3D buildings, active mode, disabled layers, chronolocation target/UTC time/height, and Wayback releases/swipe position. Debounced `history.replaceState` prevents per-frame history writes, and corrupt or out-of-range URL parameters are safely ignored.
- **GeoJSON & PNG Snapshot Export (`apps/web`):** One-click export of filtered active layers (plus Sun & Shadow overlays in chronolocation mode) as RFC 7946 GeoJSON with UTC timestamps and provider attribution/license metadata, plus non-blank WebGL PNG viewport capture (`preserveDrawingBuffer: true`) for both Live 3D Globe / Sun & Shadow and dual-canvas Wayback split-screen comparisons.
- **Performance Hardening:** Lazy-loaded `ChronolocationPanel`, `WaybackComparator`, `CameraFeedModal`, and `shadowOverlay` (`suncalc`) on demand; added Vite `manualChunks` vendor splitting and `React.memo` isolation on high-frequency HUD components.
- **CI/CD & Container Hardening:** Added Docker Buildx verification for both `apps/api/Dockerfile` and `apps/web/Dockerfile` in GitHub Actions, pnpm v12 `--legacy deploy` compatibility, container healthcheck, and coherent `1.0.0` workspace versioning.

### Previously Completed Milestones

- **Milestone 3:** Sun & Shadow chronolocation (`suncalc`, pinnable target, UTC date/time scrubbing, geodesic shadow projection, polar/horizon edge handling) and Esri World Imagery Wayback split-screen comparator (`GET /api/wayback/releases`, draggable & keyboard-accessible `SwipeHandle`, bundled fallback).
- **Milestone 2:** Live ADSB.lol / OpenSky Network aviation feed, AISStream WebSocket maritime bridge with honest DEMO fallback, extensible public camera directory with SSRF-guarded IP-pinned snapshot proxy, and HLS.js / snapshot viewer modal.
- **Milestone 1:** Monorepo scaffolding (`pnpm` workspaces), MapLibre GL JS v5 dark 3D globe + 3D OSM buildings, Hono BFF + WebSocket hub, `DataLayerProvider` architecture, and zero-key `DEMO_MODE=true` telemetry simulators.
