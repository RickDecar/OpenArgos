# OpenArgos

**OpenArgos** is an open-source geospatial OSINT workbench in the browser. It unifies three core capabilities in a single tactical dark-mode interface:

1. **Live 3D Globe (Real-Time Telemetry):** Interactive MapLibre GL JS v5 3D globe with extruded 3D OpenStreetMap buildings, toggleable OSINT data layers with live counters and filters, entity inspection, and trajectory trails.
2. **Sun & Shadow Chronolocation** _(Milestone 3)_: Client-side astronomical engine (`suncalc`) to project solar azimuth, sunrise/sunset vectors, and geodesic shadows for configurable object heights.
3. **Satellite Wayback Comparator** _(Milestone 3)_: Synchronized split-screen swipe viewer comparing historical Esri World Imagery Wayback releases over the active camera coordinates.

---

## Quick Start (Zero-Key Telemetry Demo)

OpenArgos runs its telemetry feeds locally with synthetic simulated data (`DEMO_MODE=true`) out of the box—no API keys required.

> **Network note:** Telemetry feeds, entity inspection, and synthetic camera previews work 100% locally without internet access. The vector basemap tiles and 3D OSM buildings stream from public [OpenFreeMap](https://openfreemap.org/) endpoints (no token required); when offline, the globe gracefully degrades to a dark tactical background canvas while keeping all telemetry layers interactive.

To customize ports or settings, copy `.env.example` to `.env` in the repository root (both `apps/api` and `apps/web` automatically read the root `.env`).

```bash
# 1. Install dependencies
pnpm install

# 2. Start BFF API + Web client concurrently
pnpm dev
```

- **Web Workbench:** http://localhost:5173
- **BFF API & Health:** http://localhost:4000/api/health
- **WebSocket Stream:** `ws://localhost:4000/ws`

### Useful Commands

```bash
pnpm typecheck      # Strict TypeScript check across all workspaces
pnpm lint           # ESLint flat config checks
pnpm test           # Vitest unit & integration tests
pnpm build          # Production build (shared -> api -> web)
docker compose up --build
```

---

## Architecture

```text
OpenArgos/
├── apps/
│   ├── web/        # React + TypeScript + Vite + Tailwind + MapLibre GL JS v5 + Zustand
│   └── api/        # Hono BFF (CORS, TTL cache, provider registry, WebSocket hub)
└── packages/
    └── shared/     # Zod schemas, GeoJSON entity types, DataLayerProvider contract, WS protocol
```

Every data source implements the decoupled `DataLayerProvider` interface in `packages/shared`, making it straightforward for contributors to add new open layers (TLE satellites, USGS earthquakes, NASA FIRMS fires, submarine cables, etc.). See [CLAUDE.md](./CLAUDE.md) for architecture conventions and contribution rules.

---

## Roadmap

- **Milestone 1 (Completed):** Monorepo scaffolding, MapLibre GL JS v5 dark 3D globe + 3D buildings, Hono BFF + WebSocket hub, `DataLayerProvider` architecture, realistic `DEMO_MODE=true` telemetry (ADS-B aviation, AIS maritime, public cameras), layer controls, and entity inspector.
- **Milestone 2 (Completed):** Live public OSINT feeds — ADSB.lol / OpenSky Network (BBOX queries, TTL caching, 429 backoff, live trail ring-buffer), AISStream WebSocket bridge (with `ShipStaticData` enrichment and honest DEMO fallback when no key is set), extensible public camera directory (`CAMERAS_CATALOG_PATH`), SSRF-guarded BFF media proxy, and HLS.js / snapshot modal player.
- **Milestone 3 (Current):** Sun & Shadow chronolocation (`suncalc`, pinnable target, UTC date/time scrubbing, shadow and sunrise/sunset azimuth overlays, flat-ground estimate) and Esri World Imagery Wayback swipe comparator with a cached release catalog (`GET /api/wayback/releases`, bundled fallback in `DEMO_MODE`).
- **Milestone 4:** Community provider SDK & reference plugin, URL permalinks, GeoJSON/snapshot export, performance hardening, CI/CD, and v1.0.0 release.

---

## Ethical & Legal Use

OpenArgos is strictly built for **open-source intelligence (OSINT), journalism, academic research, disaster response, maritime/aviation awareness, and education** using **publicly accessible, openly licensed data feeds**.

- **Public & Open Data Only:** OpenArgos does not include, endorse, or support scrapers that bypass authentication, paywalls, rate limits, or access controls.
- **No PII Harvesting / No Stalking:** Do not use this software to track private individuals, harass people, or violate privacy and data protection laws (such as GDPR or local telecommunications/surveillance regulations).
- **Attribution & Upstream Terms:** Users and operators deploying OpenArgos with live feeds are responsible for complying with the Terms of Service and attribution requirements of each upstream data provider (OpenStreetMap/OpenFreeMap, OpenSky Network, ADSB.lol, AISStream, Esri World Imagery Wayback, and public webcam operators).

---

## License

Released under the [MIT License](./LICENSE).
