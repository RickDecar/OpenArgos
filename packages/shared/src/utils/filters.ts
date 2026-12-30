import type {
  BoundingBox,
  EntityCollection,
  FilterValues,
  GeoEntityFeature,
  LayerFilterDefinition,
} from '../schemas/entity.js';

/**
 * Checks whether a WGS84 `(lon, lat)` point falls inside `bbox`.
 * Correctly handles antimeridian-crossing boxes where `west > east`.
 */
export function isPointInBbox(
  lon: number,
  lat: number,
  bbox?: Readonly<BoundingBox>,
): boolean {
  if (!bbox) return true;
  const [west, south, east, north] = bbox;
  if (lat < south || lat > north) return false;
  if (west <= east) {
    return lon >= west && lon <= east;
  }
  // Antimeridian wrap: e.g., [170, -10, -170, 10]
  return lon >= west || lon <= east;
}

/**
 * Checks whether a GeoJSON feature intersects `bbox` based on its geometry vertices.
 */
export function isFeatureInBbox<TMetadata extends Record<string, unknown>>(
  feature: GeoEntityFeature<TMetadata>,
  bbox?: Readonly<BoundingBox>,
): boolean {
  if (!bbox) return true;
  const geom = feature.geometry;
  if (geom.type === 'Point') {
    const [lon, lat] = geom.coordinates;
    return lon !== undefined && lat !== undefined && isPointInBbox(lon, lat, bbox);
  }
  if (geom.type === 'MultiPoint' || geom.type === 'LineString') {
    return geom.coordinates.some(
      ([lon, lat]) =>
        lon !== undefined && lat !== undefined && isPointInBbox(lon, lat, bbox),
    );
  }
  if (geom.type === 'MultiLineString' || geom.type === 'Polygon') {
    return geom.coordinates.some((ring) =>
      ring.some(
        ([lon, lat]) =>
          lon !== undefined && lat !== undefined && isPointInBbox(lon, lat, bbox),
      ),
    );
  }
  return true;
}

/**
 * Resolves a dot-delimited field path (e.g. `'metadata.vesselType'`) on an object.
 */
export function readPropertyPath(source: Record<string, unknown>, path: string): unknown {
  const segments = path.split('.');
  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Evaluates declarative `LayerFilterDefinition[]` against a list of OSINT features.
 * Shared single source of truth used by BFF providers, REST endpoints, WS hub, and Web UI.
 */
export function applyLayerFilters<TMetadata extends Record<string, unknown>>(
  features: readonly GeoEntityFeature<TMetadata>[],
  filterDefs: readonly LayerFilterDefinition[],
  filterValues?: FilterValues,
  bbox?: Readonly<BoundingBox>,
): GeoEntityFeature<TMetadata>[] {
  const hasFilters = Boolean(filterValues && Object.keys(filterValues).length > 0);
  if (!hasFilters && !bbox) return [...features];

  const defsById = new Map(filterDefs.map((def) => [def.id, def]));

  return features.filter((feature) => {
    if (!isFeatureInBbox(feature, bbox)) return false;
    if (!filterValues) return true;

    const propsRecord = feature.properties as unknown as Record<string, unknown>;

    for (const [filterId, rawValue] of Object.entries(filterValues)) {
      if (rawValue === '' || rawValue === 'all' || rawValue === undefined) continue;

      const def = defsById.get(filterId);
      if (!def) continue;

      if (def.type === 'search' && typeof rawValue === 'string') {
        const needle = rawValue.trim().toLowerCase();
        if (!needle) continue;
        const fields = def.searchFields ?? (def.field ? [def.field] : ['label', 'id']);
        const matched = fields.some((fieldPath) => {
          const candidate = readPropertyPath(propsRecord, fieldPath);
          return (
            typeof candidate === 'string' && candidate.toLowerCase().includes(needle)
          );
        });
        if (!matched) return false;
      } else if (def.type === 'select' && typeof rawValue === 'string') {
        const fieldPath = def.field ?? `metadata.${def.id}`;
        const candidate = readPropertyPath(propsRecord, fieldPath);
        if (String(candidate ?? '') !== rawValue) return false;
      } else if (def.type === 'range' && typeof rawValue === 'number') {
        if (Number.isNaN(rawValue)) continue;
        const fieldPath = def.field ?? def.id;
        const candidate = readPropertyPath(propsRecord, fieldPath);
        const numeric = typeof candidate === 'number' ? candidate : 0;
        const op = def.operator ?? 'gte';
        if (op === 'gte' && numeric < rawValue) return false;
        if (op === 'lte' && numeric > rawValue) return false;
        if (op === 'eq' && numeric !== rawValue) return false;
      } else if (def.type === 'boolean' && typeof rawValue === 'boolean') {
        if (!rawValue) continue;
        const fieldPath = def.field ?? `metadata.${def.id}`;
        const candidate = readPropertyPath(propsRecord, fieldPath);
        if (Boolean(candidate) !== rawValue) return false;
      }
    }

    return true;
  });
}

/**
 * Convenience helper to filter an entire `EntityCollection` by declarative filters and `bbox`.
 */
export function filterEntityCollection<TMetadata extends Record<string, unknown>>(
  collection: EntityCollection<TMetadata>,
  filterDefs: readonly LayerFilterDefinition[],
  filterValues?: FilterValues,
  bbox?: Readonly<BoundingBox>,
): EntityCollection<TMetadata> {
  return {
    type: 'FeatureCollection',
    features: applyLayerFilters(collection.features, filterDefs, filterValues, bbox),
  };
}
