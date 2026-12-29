import {
  applyLayerFilters,
  type DataLayerProvider,
  type EntityCollection,
  type GeoEntityFeature,
  type ProviderContext,
  type ProviderHealth,
  type ProviderQuery,
} from '@openargos/shared';

/** Supported public webcam feed classifications. */
export type CameraType = 'traffic' | 'maritime' | 'weather' | 'city';

/** Public camera metadata attached to each normalized webcam entity. */
export interface CameraMetadata extends Record<string, unknown> {
  cameraId: string;
  city: string;
  country: string;
  cameraType: CameraType;
  operator: string;
  streamFormat: 'demo-synthetic' | 'hls' | 'snapshot';
  streamUrl?: string;
  refreshSeconds: number;
  azimuthDeg: number;
  fovDeg: number;
  resolution: string;
  simulated: boolean;
}

interface CameraNode {
  id: string;
  name: string;
  lon: number;
  lat: number;
  altitudeMeters: number;
  metadata: CameraMetadata;
}

/** Clearly synthetic/demo cameras with zero attribution to real-world operators. */
const DEMO_CAMERAS: CameraNode[] = [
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
      simulated: true,
    },
  },
];

/**
 * Normalizes a raw external camera feed entry into a `GeoEntityFeature`,
 * returning `null` if coordinates, ID, or stream metadata are invalid.
 */
export function normalizeCameraRecord(
  raw: unknown,
  providerId = 'public-cameras',
): GeoEntityFeature<CameraMetadata> | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  const lon = typeof r.lon === 'number' && Number.isFinite(r.lon) ? r.lon : null;
  const lat = typeof r.lat === 'number' && Number.isFinite(r.lat) ? r.lat : null;
  if (
    !id ||
    !name ||
    lon === null ||
    lat === null ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }

  const validTypes: CameraType[] = ['traffic', 'maritime', 'weather', 'city'];
  const cameraType = validTypes.includes(r.cameraType as CameraType)
    ? (r.cameraType as CameraType)
    : 'city';

  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      id,
      providerId,
      category: 'cameras',
      label: name,
      timestamp: new Date().toISOString(),
      status: 'active',
      sourceAttribution:
        typeof r.operator === 'string' && r.operator ? r.operator : 'Public Feed',
      metadata: {
        cameraId: id,
        city: typeof r.city === 'string' ? r.city : 'Unknown',
        country: typeof r.country === 'string' ? r.country : 'Unknown',
        cameraType,
        operator: typeof r.operator === 'string' ? r.operator : 'Public Feed',
        streamFormat:
          r.streamFormat === 'hls' || r.streamFormat === 'snapshot'
            ? r.streamFormat
            : 'demo-synthetic',
        streamUrl: typeof r.streamUrl === 'string' ? r.streamUrl : undefined,
        refreshSeconds:
          typeof r.refreshSeconds === 'number' && r.refreshSeconds > 0
            ? r.refreshSeconds
            : 5,
        azimuthDeg:
          typeof r.azimuthDeg === 'number' ? ((r.azimuthDeg % 360) + 360) % 360 : 0,
        fovDeg: typeof r.fovDeg === 'number' ? r.fovDeg : 80,
        resolution: typeof r.resolution === 'string' ? r.resolution : '1280x720',
        simulated: Boolean(r.simulated ?? true),
      },
    },
  };
}

/**
 * Public camera directory provider implementing `DataLayerProvider`.
 * Milestone 1 serves synthetic demo cameras (always reporting `'demo'` status);
 * Milestone 2 connects real curated public HLS/snapshot feeds.
 */
export class PublicCamerasProvider implements DataLayerProvider<CameraMetadata> {
  readonly id = 'public-cameras';
  readonly name = 'Public Cameras';
  readonly description =
    'Extensible aggregator of public traffic, maritime, weather, and civic webcams (synthetic fixtures in Milestone 1).';
  readonly category = 'cameras' as const;
  readonly transport = 'static' as const;
  readonly attribution = {
    name: 'OpenArgos Synthetic Cam Directory (Live feeds in M2)',
    url: 'https://github.com/openargos',
    license: 'MIT / Simulated Data',
  };
  readonly capabilities = {
    supportsBbox: true,
    supportsTrails: false,
    supportsDetailFetch: true,
    supportsDemoMode: true,
  };
  readonly filters = [
    {
      id: 'cameraType',
      label: 'Feed Type',
      type: 'select' as const,
      field: 'metadata.cameraType',
      options: [
        { value: 'all', label: 'All Feeds' },
        { value: 'traffic', label: 'Traffic' },
        { value: 'maritime', label: 'Maritime / Port' },
        { value: 'weather', label: 'Weather' },
        { value: 'city', label: 'City / Civic' },
      ],
    },
  ];
  readonly styleHint = {
    color: '#f59e0b',
    icon: 'camera' as const,
    clusterable: false,
    rotateByHeading: false,
    showTrailOnSelect: false,
  };

  private lastUpdated: string = new Date().toISOString();
  private readonly isDemo = true;

  private toFeature(node: CameraNode): GeoEntityFeature<CameraMetadata> {
    return {
      type: 'Feature',
      id: node.id,
      geometry: {
        type: 'Point',
        coordinates: [node.lon, node.lat],
      },
      properties: {
        id: node.id,
        providerId: this.id,
        category: this.category,
        label: node.name,
        timestamp: new Date().toISOString(),
        headingDeg: node.metadata.azimuthDeg,
        altitudeMeters: node.altitudeMeters,
        status: 'active',
        sourceAttribution: node.metadata.operator,
        metadata: node.metadata,
      },
    };
  }

  async initialize(ctx: ProviderContext): Promise<void> {
    this.lastUpdated = new Date().toISOString();
    if (!ctx.demoMode) {
      ctx.logger.warn(
        'DEMO_MODE=false requested, but live public camera feeds land in Milestone 2; staying in explicit DEMO status.',
        { providerId: this.id },
      );
    }
  }

  async fetchSnapshot(
    query: ProviderQuery,
    _ctx: ProviderContext,
  ): Promise<EntityCollection<CameraMetadata>> {
    const allFeatures = DEMO_CAMERAS.map((c) => this.toFeature(c));
    let filtered = applyLayerFilters(
      allFeatures,
      this.filters,
      query.filters,
      query.bbox,
    );

    if (query.limit && query.limit > 0) {
      filtered = filtered.slice(0, query.limit);
    }

    return {
      type: 'FeatureCollection',
      features: filtered,
    };
  }

  async fetchEntityDetail(
    entityId: string,
    _ctx: ProviderContext,
  ): Promise<GeoEntityFeature<CameraMetadata> | null> {
    const match = DEMO_CAMERAS.find((c) => c.id === entityId);
    return match ? this.toFeature(match) : null;
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      status: this.isDemo ? 'demo' : 'ok',
      lastUpdated: this.lastUpdated,
      entityCount: DEMO_CAMERAS.length,
      message: `${DEMO_CAMERAS.length} synthetic demo cameras active`,
    };
  }
}
