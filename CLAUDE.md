# CLAUDE.md — OpenArgos Engineering Guide

This file defines the architecture, conventions, commands, and non-negotiable engineering rules for **OpenArgos**, an open-source geospatial OSINT workbench in the browser.

---

## 1. Project Mission & Non-Negotiable Principles

OpenArgos unifies three geospatial intelligence capabilities in a single tactical dark-mode web interface:

1. **Live 3D Globe**: Real-time open telemetry (ADS-B aviation, AIS maritime, public cameras, extensible community layers) with 3D OSM extruded buildings and entity inspection.
2. **Sun & Shadow Chronolocation**: Client-side astronomical calculation (`suncalc`) with interactive date/time scrubbing, solar azimuth/elevation overlays, and geodesic shadow projection for configurable object heights.
3. **Satellite Wayback Comparator**: Split-screen swipe comparison of historical satellite imagery via public Esri World Imagery Wayback WMTS/XYZ layers synced to the active camera coordinates.

### Core Principles

- **Offline-First / Zero-Key DX**: `DEMO_MODE=true` must always work out of the box with `pnpm dev` using realistic simulated data. Contributors must never be blocked by API keys.
- **Public & Open Data Only**: Never integrate private, leaked, paywalled, auth-bypassed, or non-consensual data sources. Every provider must declare attribution and license metadata.
- **Decoupled Provider Architecture**: All telemetry/overlay data sources MUST implement the shared `DataLayerProvider` contract in `packages/shared`.
- **Zero Vendor Lock-in**: Use open-source geospatial tooling (MapLibre GL JS + OpenFreeMap + public tiles). Do not introduce paid tokens (e.g., Mapbox, Cesium Ion) as hard dependencies.

---

## 2. Tech Stack

| Layer         | Technology                         | Rationale                                                                                         |
| ------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| Monorepo      | `pnpm` workspaces                  | Fast, strict dependency isolation, minimal boilerplate                                            |
| Frontend      | React 19 + TypeScript + Vite       | Fast HMR, strong typing, wide contributor familiarity                                             |
| Styling       | Tailwind CSS (dark tactical theme) | Rapid, consistent UI with zero runtime overhead                                                   |
| State         | Zustand (sliced store)             | Lightweight, selector-friendly state for 60fps camera/telemetry updates                           |
| Map / Globe   | **MapLibre GL JS (v5+)**           | Native `globe` projection, 3D OSM `fill-extrusion`, BSD-3 license, lightweight split-screen swipe |
| Astronomy     | `suncalc` + geodesic utilities     | Pure client-side, deterministic solar ephemeris and shadow geometry                               |
| Backend (BFF) | Node.js + TypeScript + **Hono**    | Lightweight, web-standard APIs, easy Vitest testing, CORS/cache/WebSocket proxy                   |
| Validation    | **Zod** (`packages/shared`)        | Single source of truth for runtime validation and TypeScript types                                |
| Testing       | Vitest + Testing Library           | Fast unit and integration tests across all packages                                               |
| Quality       | ESLint (flat config) + Prettier    | Consistent formatting and static checks                                                           |
| Containers    | Docker + `docker-compose.yml`      | Reproducible local and production deployment                                                      |

---

## 3. Monorepo Structure & Boundaries

```text
OpenArgos/
├── apps/
│   ├── web/                # React + Vite + MapLibre GL JS client
│   └── api/                # Hono BFF (REST proxy, cache, WebSocket hub, providers)
├── packages/
│   └── shared/             # Shared Zod schemas, GeoJSON entity types, DataLayerProvider contract, WS protocol
├── docker-compose.yml
├── .env.example
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── CLAUDE.md
└── README.md
```

### Strict Dependency Direction

- `packages/shared` MUST NOT import from `apps/web` or `apps/api`, and MUST NOT depend on React, MapLibre, or Node-only APIs (`fs`, `http`, etc.).
- `apps/api` imports from `packages/shared` only.
- `apps/web` imports from `packages/shared` only (communicates with `apps/api` exclusively via typed HTTP/WebSocket contracts).
- Never bypass `apps/api` from `apps/web` for third-party telemetry feeds that require CORS proxying, caching, or rate-limit protection.

---

## 4. Standard Commands

_(Active once Milestone 1 scaffolding is initialized)_

```bash
# Install dependencies
pnpm install

# Run frontend + BFF concurrently (defaults to DEMO_MODE=true if no keys set)
pnpm dev

# Run individual workspaces
pnpm --filter @openargos/web dev
pnpm --filter @openargos/api dev

# Typechecking across all workspaces
pnpm typecheck

# Linting & formatting
pnpm lint
pnpm format:check
pnpm format

# Run tests (Vitest)
pnpm test
pnpm --filter @openargos/api test

# Production build
pnpm build

# Docker local stack
docker compose up --build
```

---

## 5. Architecture & Coding Conventions

### TypeScript & Validation

- `strict: true`, `noUncheckedIndexedAccess: true`, and `exactOptionalPropertyTypes: true` (where practical) across all packages.
- Avoid `any`. Use `unknown` + Zod parsing at every external boundary (third-party OSINT APIs, WebSocket messages, query params, env vars).
- All environment variables in `apps/api` MUST be parsed via a Zod schema at startup (`apps/api/src/config/env.ts`).

### MapLibre & Rendering Performance

- Never trigger full React re-renders on every WebSocket telemetry tick. Update MapLibre `GeoJSONSource.setData()` via throttled/batched updates or refs synced with Zustand subscriptions.
- Keep camera state (`center`, `zoom`, `bearing`, `pitch`, `projection`) cleanly synchronized so toggling between **Live 3D Globe**, **Chronolocation**, and **Wayback Comparator** preserves the exact geographic focus.
- Dispose MapLibre instances, WebGL resources, timers, and WebSocket listeners cleanly on unmount.

### Adding a New `DataLayerProvider`

Every OSINT data source in `apps/api/src/providers/<provider-id>/` MUST:

1. Implement `DataLayerProvider<TProps>` from `@openargos/shared`.
2. Normalize all records into `GeoEntityFeature<TProps>` (valid WGS84 `[lon, lat]`, ISO-8601 UTC timestamps, explicit attribution).
3. Respect upstream rate limits using the shared BFF TTL cache / throttling utilities.
4. Provide a realistic simulator or fixture fallback when `DEMO_MODE=true` (or when optional API keys are missing).
5. Include Vitest unit tests verifying payload normalization against recorded fixtures and malformed upstream responses.
6. Register itself in `apps/api/src/providers/registry.ts`.

### Chronolocation Accuracy Rules

- Always store and compute solar timestamps internally in **UTC** (ISO-8601 / epoch ms) and convert to local/display timezone only at the UI presentation layer.
- Handle polar edge cases gracefully (midnight sun, polar night where sunrise/sunset is `NaN`, or sun altitude `<= 0°` where no shadow is cast).
- Cap projected shadow length when sun elevation approaches `0°` (e.g., `< 1°` altitude) to avoid infinite/broken GeoJSON geometries.

### Security & Ethical Guardrails

- **SSRF Protection**: Any BFF proxy endpoint (e.g., camera stream thumbnails or Wayback metadata) MUST validate URLs against explicit allowlists or block private/loopback/link-local IP ranges (`127.0.0.0/8`, `10.0.0.0/8`, `169.254.0.0/16`, `::1`, etc.).
- **Camera Player Safety**: Never inject raw third-party HTML/scripts. Render streams strictly through vetted players (HLS.js `<video>`, `<img>` snapshots, or strictly sandboxed iframes only for verified providers).
- **No Secrets in Repo**: Never commit `.env` files or API keys. Document all optional env vars in `.env.example`.

---

## 6. Git & Workflow Conventions

- **Codebase Conventions (Confirmed for Open Source adoption):** English identifiers/comments, Prettier `singleQuote: true` (`.prettierrc`), feature-based frontend organization (`apps/web/src/features/`), relative imports within workspaces (`@openargos/shared` across workspaces), top-level function declarations, and Conventional Commits.
- **Branch naming**: `feat/<scope>`, `fix/<scope>`, `docs/<scope>`, `refactor/<scope>`, `chore/<scope>`.
- **Commit style**: Conventional Commits (`feat(chronolocation): add geodesic shadow projection`, `fix(api): handle OpenSky 429 backoff`).
- **PR / Milestone Gate**: Before considering any milestone or feature complete, run:
  1. `pnpm typecheck`
  2. `pnpm lint`
  3. `pnpm test`
  4. `pnpm build`
  5. Verify `DEMO_MODE=true pnpm dev` starts cleanly with zero console errors.
