import fs from 'node:fs';
import { z } from 'zod';
import { resolveFromMonorepoRoot } from '../../config/env.js';

/** Supported public webcam feed classifications. */
export type CameraType = 'traffic' | 'maritime' | 'weather' | 'city';

/** Supported safe playback formats for public cameras (zero raw HTML/script injection). */
export type CameraStreamFormat = 'demo-synthetic' | 'hls' | 'snapshot';

/** Public camera metadata attached to each normalized webcam entity. */
export interface CameraMetadata extends Record<string, unknown> {
  cameraId: string;
  city: string;
  country: string;
  cameraType: CameraType;
  operator: string;
  streamFormat: CameraStreamFormat;
  streamUrl?: string;
  /** Official public webpage where the webcam operator publishes this feed. */
  sourcePageUrl?: string;
  /** BFF proxy path for CORS-safe, SSRF-guarded image snapshots. */
  proxyMediaPath?: string;
  refreshSeconds: number;
  azimuthDeg: number;
  fovDeg: number;
  resolution: string;
  license?: string;
  simulated: boolean;
}

/** Internal catalog entry representing a single public or demo camera node. */
export interface CameraNode {
  id: string;
  name: string;
  lon: number;
  lat: number;
  altitudeMeters: number;
  metadata: CameraMetadata;
}

/** Zod schema validating external JSON camera catalog entries (`CAMERAS_CATALOG_PATH`). */
export const externalCameraEntrySchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(160),
  lon: z.number().finite().min(-180).max(180),
  lat: z.number().finite().min(-90).max(90),
  altitudeMeters: z.number().finite().default(0),
  city: z.string().min(1).default('Unknown'),
  country: z.string().min(1).default('Unknown'),
  cameraType: z.enum(['traffic', 'maritime', 'weather', 'city']).default('weather'),
  operator: z.string().min(1),
  streamFormat: z.enum(['hls', 'snapshot']),
  streamUrl: z.string().url(),
  sourcePageUrl: z.string().url().optional(),
  refreshSeconds: z.number().int().min(2).max(3600).default(30),
  azimuthDeg: z.number().min(0).max(360).default(0),
  fovDeg: z.number().min(10).max(180).default(80),
  resolution: z.string().min(1).default('1280x720'),
  license: z.string().min(1).default('Public Open Feed'),
});

/** Clearly synthetic/demo cameras used when `DEMO_MODE=true`. */
export const DEMO_CAMERAS: CameraNode[] = [
  {
    id: 'cam-mad-sol',
    name: 'Madrid — Synthetic Plaza Cam 01',
    lon: -3.7038,
    lat: 40.4169,
    altitudeMeters: 667,
    metadata: {
      cameraId: 'SIM-CAM-001',
      city: 'Madrid',
      country: 'Spain',
      cameraType: 'city',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 2,
      azimuthDeg: 115,
      fovDeg: 78,
      resolution: '1920x1080',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
  {
    id: 'cam-gib-strait',
    name: 'Gibraltar — Synthetic Strait Cam 02',
    lon: -5.3456,
    lat: 36.1095,
    altitudeMeters: 48,
    metadata: {
      cameraId: 'SIM-CAM-002',
      city: 'Gibraltar',
      country: 'Gibraltar',
      cameraType: 'maritime',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 2,
      azimuthDeg: 195,
      fovDeg: 92,
      resolution: '1920x1080',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
  {
    id: 'cam-lon-thames',
    name: 'London — Synthetic River Cam 03',
    lon: -0.1219,
    lat: 51.5008,
    altitudeMeters: 22,
    metadata: {
      cameraId: 'SIM-CAM-003',
      city: 'London',
      country: 'United Kingdom',
      cameraType: 'traffic',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 3,
      azimuthDeg: 270,
      fovDeg: 72,
      resolution: '1280x720',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
  {
    id: 'cam-rtm-port',
    name: 'Rotterdam — Synthetic Harbor Cam 04',
    lon: 4.1045,
    lat: 51.9698,
    altitudeMeters: 35,
    metadata: {
      cameraId: 'SIM-CAM-004',
      city: 'Rotterdam',
      country: 'Netherlands',
      cameraType: 'maritime',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 2,
      azimuthDeg: 310,
      fovDeg: 85,
      resolution: '1920x1080',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
  {
    id: 'cam-par-seine',
    name: 'Paris — Synthetic Ringway Cam 05',
    lon: 2.2833,
    lat: 48.8778,
    altitudeMeters: 42,
    metadata: {
      cameraId: 'SIM-CAM-005',
      city: 'Paris',
      country: 'France',
      cameraType: 'traffic',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 3,
      azimuthDeg: 45,
      fovDeg: 68,
      resolution: '1280x720',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
  {
    id: 'cam-ath-piraeus',
    name: 'Piraeus — Synthetic Port Cam 06',
    lon: 23.6355,
    lat: 37.9429,
    altitudeMeters: 18,
    metadata: {
      cameraId: 'SIM-CAM-006',
      city: 'Piraeus',
      country: 'Greece',
      cameraType: 'maritime',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 2,
      azimuthDeg: 215,
      fovDeg: 88,
      resolution: '1920x1080',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
  {
    id: 'cam-rek-weather',
    name: 'Reykjavik — Synthetic Meteo Cam 07',
    lon: -21.9426,
    lat: 64.1512,
    altitudeMeters: 14,
    metadata: {
      cameraId: 'SIM-CAM-007',
      city: 'Reykjavik',
      country: 'Iceland',
      cameraType: 'weather',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 5,
      azimuthDeg: 350,
      fovDeg: 100,
      resolution: '1920x1080',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
  {
    id: 'cam-nyc-harbor',
    name: 'New York — Synthetic Bay Cam 08',
    lon: -74.017,
    lat: 40.7033,
    altitudeMeters: 28,
    metadata: {
      cameraId: 'SIM-CAM-008',
      city: 'New York',
      country: 'United States',
      cameraType: 'maritime',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      streamFormat: 'demo-synthetic',
      refreshSeconds: 2,
      azimuthDeg: 210,
      fovDeg: 80,
      resolution: '1920x1080',
      license: 'MIT / Simulated Data',
      simulated: true,
    },
  },
];

/**
 * Live-verified US Federal Public Domain observatory webcams (USGS Hawaiian Volcano Observatory).
 * Every URL has been verified HTTP 200 image/jpeg with active Last-Modified timestamps and links
 * to its official USGS webcams page (zero PII, zero auth bypass).
 */
export const PUBLIC_LIVE_CAMERAS: CameraNode[] = [
  {
    id: 'usgs-kilauea-kwcam',
    name: 'Kilauea — Halemaʻumaʻu West Rim (USGS HVO KWcam)',
    lon: -155.2869,
    lat: 19.4069,
    altitudeMeters: 1247,
    metadata: {
      cameraId: 'USGS-KWcam',
      city: 'Volcano, HI',
      country: 'United States',
      cameraType: 'weather',
      operator: 'USGS Hawaiian Volcano Observatory',
      streamFormat: 'snapshot',
      streamUrl: 'https://volcanoes.usgs.gov/cams/KWcam/images/M.jpg',
      sourcePageUrl: 'https://www.usgs.gov/volcanoes/kilauea/webcams',
      proxyMediaPath: '/api/layers/public-cameras/media/usgs-kilauea-kwcam',
      refreshSeconds: 60,
      azimuthDeg: 95,
      fovDeg: 75,
      resolution: '1280x720',
      license: 'US Federal Public Domain',
      simulated: false,
    },
  },
  {
    id: 'usgs-kilauea-v1cam',
    name: 'Kilauea — Halemaʻumaʻu Crater Floor (USGS HVO V1cam)',
    lon: -155.2764,
    lat: 19.4076,
    altitudeMeters: 1210,
    metadata: {
      cameraId: 'USGS-V1cam',
      city: 'Volcano, HI',
      country: 'United States',
      cameraType: 'weather',
      operator: 'USGS Hawaiian Volcano Observatory',
      streamFormat: 'snapshot',
      streamUrl: 'https://volcanoes.usgs.gov/cams/V1cam/images/M.jpg',
      sourcePageUrl: 'https://www.usgs.gov/volcanoes/kilauea/webcams',
      proxyMediaPath: '/api/layers/public-cameras/media/usgs-kilauea-v1cam',
      refreshSeconds: 60,
      azimuthDeg: 270,
      fovDeg: 75,
      resolution: '1280x720',
      license: 'US Federal Public Domain',
      simulated: false,
    },
  },
  {
    id: 'usgs-maunaloa-mlcam',
    name: 'Mauna Loa — Mokuʻāweoweo North Rim (USGS HVO MLcam)',
    lon: -155.5955,
    lat: 19.4785,
    altitudeMeters: 4169,
    metadata: {
      cameraId: 'USGS-MLcam',
      city: 'Hawaii Island, HI',
      country: 'United States',
      cameraType: 'weather',
      operator: 'USGS Hawaiian Volcano Observatory',
      streamFormat: 'snapshot',
      streamUrl: 'https://volcanoes.usgs.gov/cams/MLcam/images/M.jpg',
      sourcePageUrl: 'https://www.usgs.gov/volcanoes/mauna-loa/webcams',
      proxyMediaPath: '/api/layers/public-cameras/media/usgs-maunaloa-mlcam',
      refreshSeconds: 60,
      azimuthDeg: 185,
      fovDeg: 80,
      resolution: '1280x720',
      license: 'US Federal Public Domain',
      simulated: false,
    },
  },
  {
    id: 'usgs-maunaloa-m3cam',
    name: 'Mauna Loa — Southwest Rift Zone (USGS HVO M3cam)',
    lon: -155.622,
    lat: 19.442,
    altitudeMeters: 3980,
    metadata: {
      cameraId: 'USGS-M3cam',
      city: 'Hawaii Island, HI',
      country: 'United States',
      cameraType: 'weather',
      operator: 'USGS Hawaiian Volcano Observatory',
      streamFormat: 'snapshot',
      streamUrl: 'https://volcanoes.usgs.gov/cams/M3cam/images/M.jpg',
      sourcePageUrl: 'https://www.usgs.gov/volcanoes/mauna-loa/webcams',
      proxyMediaPath: '/api/layers/public-cameras/media/usgs-maunaloa-m3cam',
      refreshSeconds: 60,
      azimuthDeg: 210,
      fovDeg: 80,
      resolution: '1280x720',
      license: 'US Federal Public Domain',
      simulated: false,
    },
  },
];

/**
 * Loads and validates additional community camera entries from `CAMERAS_CATALOG_PATH`.
 * Relative paths are resolved against the monorepo root (not `apps/api`).
 * Invalid entries are skipped safely without failing startup.
 */
export function loadExternalCameraCatalog(
  filePath: string,
  onWarn?: (msg: string, meta?: Record<string, unknown>) => void,
): CameraNode[] {
  const resolvedPath = resolveFromMonorepoRoot(filePath);
  if (!fs.existsSync(resolvedPath)) {
    onWarn?.('CAMERAS_CATALOG_PATH does not exist', { filePath, resolvedPath });
    return [];
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  } catch (err) {
    onWarn?.('Failed to parse CAMERAS_CATALOG_PATH JSON', {
      resolvedPath,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }

  if (!Array.isArray(rawJson)) {
    onWarn?.('CAMERAS_CATALOG_PATH must contain a JSON array', { resolvedPath });
    return [];
  }

  const nodes: CameraNode[] = [];
  for (const item of rawJson) {
    const parsed = externalCameraEntrySchema.safeParse(item);
    if (!parsed.success) {
      onWarn?.('Skipping invalid camera catalog entry', {
        issues: parsed.error.issues.map((i) => i.message),
      });
      continue;
    }
    const c = parsed.data;
    nodes.push({
      id: c.id,
      name: c.name,
      lon: c.lon,
      lat: c.lat,
      altitudeMeters: c.altitudeMeters,
      metadata: {
        cameraId: c.id,
        city: c.city,
        country: c.country,
        cameraType: c.cameraType,
        operator: c.operator,
        streamFormat: c.streamFormat,
        streamUrl: c.streamUrl,
        sourcePageUrl: c.sourcePageUrl,
        proxyMediaPath:
          c.streamFormat === 'snapshot'
            ? `/api/layers/public-cameras/media/${encodeURIComponent(c.id)}`
            : undefined,
        refreshSeconds: c.refreshSeconds,
        azimuthDeg: c.azimuthDeg,
        fovDeg: c.fovDeg,
        resolution: c.resolution,
        license: c.license,
        simulated: false,
      },
    });
  }

  return nodes;
}
