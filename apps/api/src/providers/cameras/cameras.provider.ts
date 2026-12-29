import {
  applyLayerFilters,
  type DataLayerProvider,
  type EntityCollection,
  type GeoEntityFeature,
  type ProviderContext,
  type ProviderHealth,
  type ProviderQuery,
} from '@openargos/shared';
import {
  DEMO_CAMERAS,
  PUBLIC_LIVE_CAMERAS,
  loadExternalCameraCatalog,
  type CameraMetadata,
  type CameraNode,
  type CameraType,
} from './catalog.js';

export type { CameraMetadata, CameraNode, CameraType } from './catalog.js';

/** Optional configuration overrides for `PublicCamerasProvider`. */
export interface PublicCamerasProviderOptions {
  catalogPath?: string;
  extraLiveCameras?: CameraNode[];
}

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

  const streamFormat =
    r.streamFormat === 'hls' || r.streamFormat === 'snapshot'
      ? r.streamFormat
      : 'demo-synthetic';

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
        streamFormat,
        streamUrl: typeof r.streamUrl === 'string' ? r.streamUrl : undefined,
        proxyMediaPath:
          streamFormat === 'snapshot'
            ? `/api/layers/public-cameras/media/${encodeURIComponent(id)}`
            : undefined,
        refreshSeconds:
          typeof r.refreshSeconds === 'number' && r.refreshSeconds > 0
            ? r.refreshSeconds
            : 30,
        azimuthDeg:
          typeof r.azimuthDeg === 'number' ? ((r.azimuthDeg % 360) + 360) % 360 : 0,
        fovDeg: typeof r.fovDeg === 'number' ? r.fovDeg : 80,
        resolution: typeof r.resolution === 'string' ? r.resolution : '1280x720',
        simulated: Boolean(r.simulated ?? streamFormat === 'demo-synthetic'),
      },
    },
  };
}

/**
 * Extensible public camera aggregator implementing `DataLayerProvider`.
 * - `DEMO_MODE=true`: serves clearly marked synthetic cameras (`status: 'demo'`).
 * - `DEMO_MODE=false`: serves curated public-domain observatory/weather webcams plus
 *   any validated entries loaded from `CAMERAS_CATALOG_PATH` (`status: 'ok'`).
 */
export class PublicCamerasProvider implements DataLayerProvider<CameraMetadata> {
  readonly id = 'public-cameras';
  readonly name = 'Public Cameras';
  readonly description =
    'Extensible aggregator of public traffic, maritime, weather, and observatory webcams (HLS / SSRF-guarded snapshot proxy).';
  readonly category = 'cameras' as const;
  readonly transport = 'static' as const;
  readonly attribution = {
    name: 'USGS Public Domain Webcams / OpenArgos Camera Directory',
    url: 'https://volcanoes.usgs.gov',
    license: 'Public Domain / Open Feeds',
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
        { value: 'weather', label: 'Weather / Observatory' },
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

  private readonly catalogPath?: string;
  private readonly extraLiveCameras: CameraNode[];
  private activeCameras: CameraNode[] = DEMO_CAMERAS;
  private lastUpdated: string = new Date().toISOString();
  private isDemo = true;

  constructor(options: PublicCamerasProviderOptions = {}) {
    this.catalogPath = options.catalogPath?.trim() || undefined;
    this.extraLiveCameras = options.extraLiveCameras ?? [];
  }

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

  /** Looks up an active camera node by ID (used by the SSRF-guarded media proxy). */
  getCameraNode(cameraId: string): CameraNode | undefined {
    return this.activeCameras.find((c) => c.id === cameraId);
  }

  async initialize(ctx: ProviderContext): Promise<void> {
    this.isDemo = ctx.demoMode;
    this.lastUpdated = new Date().toISOString();

    if (this.isDemo) {
      this.activeCameras = DEMO_CAMERAS;
      return;
    }

    const external = this.catalogPath
      ? loadExternalCameraCatalog(this.catalogPath, (msg, meta) =>
          ctx.logger.warn(msg, meta),
        )
      : [];

    const byId = new Map<string, CameraNode>();
    for (const cam of [...PUBLIC_LIVE_CAMERAS, ...this.extraLiveCameras, ...external]) {
      byId.set(cam.id, cam);
    }
    this.activeCameras = Array.from(byId.values());
  }

  async fetchSnapshot(
    query: ProviderQuery,
    _ctx: ProviderContext,
  ): Promise<EntityCollection<CameraMetadata>> {
    const allFeatures = this.activeCameras.map((c) => this.toFeature(c));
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
    const match = this.activeCameras.find((c) => c.id === entityId);
    return match ? this.toFeature(match) : null;
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      status: this.isDemo ? 'demo' : 'ok',
      lastUpdated: this.lastUpdated,
      entityCount: this.activeCameras.length,
      message: this.isDemo
        ? `${this.activeCameras.length} synthetic demo cameras active`
        : `${this.activeCameras.length} public open cameras ready`,
    };
  }
}
