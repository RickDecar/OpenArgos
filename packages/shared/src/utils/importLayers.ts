import {
  MAX_IMPORT_FEATURES_PER_LAYER,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_NESTING_DEPTH,
  MAX_IMPORT_VERTICES_PER_LAYER,
  countGeometryVertices,
  importedGeometrySchema,
  type ImportedFeature,
  type ImportedGeometry,
  type ImportedLayer,
  type ImportedLayerFormat,
} from '../schemas/workspace.js';

const PALETTE = [
  '#f472b6',
  '#34d399',
  '#fbbf24',
  '#a78bfa',
  '#fb7185',
  '#22d3ee',
  '#f97316',
  '#84cc16',
] as const;

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type ParseImportResult =
  { ok: true; layer: ImportedLayer } | { ok: false; error: string };

export interface RawImportedFeatureInput {
  geometry: unknown;
  name?: string;
  description?: string;
  timestamp?: string;
  simulated?: boolean;
}

/**
 * Strips HTML/script/style markup and collapses whitespace into safe plain text
 * using a strict O(n) single-pass scanner (immune to quadratic regex backtracking
 * on adversarial inputs such as 5 MB of unclosed `<` characters).
 * Never returns HTML; output is meant to be rendered strictly as text content.
 */
export function sanitizePlainText(raw: string, maxLen: number): string {
  if (maxLen <= 0 || raw.length === 0) return '';

  const len = raw.length;
  const out: string[] = [];
  let outLen = 0;
  let prevSpace = true;
  let noMoreGt = false;
  let i = 0;

  const pushChar = (ch: string) => {
    const isSpace =
      ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
    if (isSpace) {
      if (!prevSpace && outLen < maxLen) {
        out.push(' ');
        outLen += 1;
        prevSpace = true;
      }
      return;
    }
    if (outLen < maxLen) {
      out.push(ch);
      outLen += 1;
      prevSpace = false;
    }
  };

  while (i < len && outLen < maxLen) {
    const ch = raw[i]!;

    // Strip CDATA delimiters linearly while keeping inner text subject to tag stripping
    if (ch === '<' && raw.startsWith('<![CDATA[', i)) {
      i += 9;
      continue;
    }
    if (ch === ']' && raw.startsWith(']]>', i)) {
      i += 3;
      continue;
    }

    if (ch === '<' && !noMoreGt) {
      const gt = raw.indexOf('>', i + 1);
      if (gt === -1) {
        // No closing `>` exists anywhere in the remaining input: never scan again (O(n))
        noMoreGt = true;
        pushChar(ch);
        i += 1;
        continue;
      }

      // Check for <script...> or <style...> blocks and skip them linearly
      const tagPreview = raw
        .slice(i + 1, Math.min(gt, i + 16))
        .trimStart()
        .toLowerCase();
      const isScript =
        tagPreview.startsWith('script') &&
        (tagPreview.length === 6 || /[\s/>]/.test(tagPreview[6]!));
      const isStyle =
        tagPreview.startsWith('style') &&
        (tagPreview.length === 5 || /[\s/>]/.test(tagPreview[5]!));

      if (isScript || isStyle) {
        const needle = isScript ? '</script' : '</style';
        const lowerTail = raw.slice(gt + 1).toLowerCase();
        const closeRel = lowerTail.indexOf(needle);
        if (closeRel === -1) {
          // Unclosed script/style tag: discard tail safely
          break;
        }
        const closeGt = raw.indexOf('>', gt + 1 + closeRel + needle.length);
        if (closeGt === -1) break;
        pushChar(' ');
        i = closeGt + 1;
        continue;
      }

      // Normal HTML/XML tag: replace with a single space boundary and jump past `>`
      pushChar(' ');
      i = gt + 1;
      continue;
    }

    pushChar(ch);
    i += 1;
  }

  return out.join('').trim().slice(0, maxLen);
}

/**
 * Parses untrusted JSON while enforcing maximum nesting depth and rejecting
 * prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 */
export function safeJsonParse(
  rawText: string,
  maxDepth = MAX_IMPORT_NESTING_DEPTH,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const byteSize = new TextEncoder().encode(rawText).byteLength;
  if (byteSize > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      error: `File exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB local import limit.`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }

  // Iterative depth + forbidden-key walk (immune to call-stack overflow)
  const stack: Array<{ node: unknown; depth: number }> = [{ node: parsed, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > maxDepth) {
      return {
        ok: false,
        error: `JSON nesting depth exceeds maximum allowed (${maxDepth}).`,
      };
    }
    const { node, depth } = current;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        stack.push({ node: node[i], depth: depth + 1 });
      }
    } else if (node !== null && typeof node === 'object') {
      for (const key of Object.keys(node as Record<string, unknown>)) {
        if (FORBIDDEN_JSON_KEYS.has(key)) {
          return {
            ok: false,
            error: `Forbidden key "${key}" rejected in untrusted JSON.`,
          };
        }
        stack.push({
          node: (node as Record<string, unknown>)[key],
          depth: depth + 1,
        });
      }
    }
  }

  return { ok: true, value: parsed };
}

function visitPositions(
  geom: ImportedGeometry,
  cb: (lon: number, lat: number) => void,
): void {
  if (geom.type === 'Point') {
    cb(geom.coordinates[0], geom.coordinates[1]);
  } else if (geom.type === 'MultiPoint' || geom.type === 'LineString') {
    for (const p of geom.coordinates) cb(p[0], p[1]);
  } else if (geom.type === 'MultiLineString' || geom.type === 'Polygon') {
    for (const ring of geom.coordinates) {
      for (const p of ring) cb(p[0], p[1]);
    }
  } else if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates) {
      for (const ring of poly) {
        for (const p of ring) cb(p[0], p[1]);
      }
    }
  }
}

export function computeImportedBounds(
  features: readonly ImportedFeature[],
): [number, number, number, number] | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  let any = false;
  for (const f of features) {
    visitPositions(f.geometry, (lon, lat) => {
      any = true;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    });
  }
  return any ? [west, south, east, north] : null;
}

function pickColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length]!;
}

function baseLayerName(filename: string): string {
  const clean = sanitizePlainText(
    filename.replace(/^.*[\\/]/, '').replace(/\.(geo)?json$|\.(kml|gpx)$/i, ''),
    120,
  );
  return clean || 'Imported layer';
}

/**
 * Validates raw geometry items into a bounded `ImportedLayer`, enforcing
 * WGS84 coordinates, per-layer feature cap (`5 000`), per-layer vertex cap
 * (`50 000`), plain-text sanitization, and honest DEMO provenance preservation.
 */
export function buildImportedLayerFromItems(
  items: readonly RawImportedFeatureInput[],
  filename: string,
  format: ImportedLayerFormat,
  options: {
    nowIso?: string;
    initialDropped?: number;
    initialTruncated?: boolean;
    fileContainsDemoData?: boolean;
  } = {},
): ParseImportResult {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const features: ImportedFeature[] = [];
  let droppedCount = options.initialDropped ?? 0;
  let truncated = options.initialTruncated ?? false;
  let vertexCount = 0;
  let containsDemoData = Boolean(options.fileContainsDemoData);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) {
      droppedCount += 1;
      continue;
    }
    const geomResult = importedGeometrySchema.safeParse(item.geometry);
    if (!geomResult.success) {
      droppedCount += 1;
      continue;
    }
    const geomVertices = countGeometryVertices(geomResult.data);
    if (geomVertices > MAX_IMPORT_VERTICES_PER_LAYER) {
      droppedCount += 1;
      truncated = true;
      continue;
    }
    if (
      features.length >= MAX_IMPORT_FEATURES_PER_LAYER ||
      vertexCount + geomVertices > MAX_IMPORT_VERTICES_PER_LAYER
    ) {
      truncated = true;
      break;
    }

    const name =
      sanitizePlainText(item.name ?? '', 160) || `Feature ${features.length + 1}`;
    const description = item.description
      ? sanitizePlainText(item.description, 600) || undefined
      : undefined;
    const timestamp = item.timestamp
      ? sanitizePlainText(item.timestamp, 64) || undefined
      : undefined;
    const simulated = Boolean(item.simulated || options.fileContainsDemoData);
    if (simulated) containsDemoData = true;

    features.push({
      type: 'Feature',
      id: `${format}-${features.length + 1}`,
      geometry: geomResult.data,
      properties: {
        name,
        ...(description ? { description } : {}),
        ...(timestamp ? { timestamp } : {}),
        sourceFormat: format,
        ...(simulated ? { simulated: true } : {}),
      },
    });
    vertexCount += geomVertices;
  }

  if (features.length === 0) {
    return {
      ok: false,
      error: truncated
        ? `Geometry exceeds the ${MAX_IMPORT_VERTICES_PER_LAYER.toLocaleString()} vertex limit.`
        : 'No valid WGS84 features found in file.',
    };
  }

  const name = baseLayerName(filename);
  const id = `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  return {
    ok: true,
    layer: {
      id,
      name,
      format,
      color: pickColor(`${name}:${nowIso}`),
      visible: true,
      featureCount: features.length,
      vertexCount,
      droppedCount,
      truncated,
      ...(containsDemoData ? { containsDemoData: true } : {}),
      createdAt: nowIso,
      bounds: computeImportedBounds(features),
      features,
    },
  };
}

function detectFeatureDemoProvenance(props: Record<string, unknown>): boolean {
  if (props.simulated === true) return true;
  if (typeof props.sourceAttribution === 'string') {
    if (/\b(SIMULATED|DEMO)\b/i.test(props.sourceAttribution)) return true;
  }
  return false;
}

/**
 * Pure Node/browser GeoJSON local import parser (strict WGS84, vertex & depth caps,
 * prototype-pollution safe, and preserves `simulated` / `DEMO` provenance).
 */
export function parseGeoJsonImport(
  rawText: string,
  filename: string,
  nowIso = new Date().toISOString(),
): ParseImportResult {
  const safe = safeJsonParse(rawText);
  if (!safe.ok) return safe;

  const parsed = safe.value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'GeoJSON root must be an object.' };
  }

  const root = parsed as Record<string, unknown>;
  const rootMeta =
    root.metadata && typeof root.metadata === 'object' && !Array.isArray(root.metadata)
      ? (root.metadata as Record<string, unknown>)
      : null;
  const fileContainsDemoData =
    rootMeta?.dataMode === 'demo' ||
    (rootMeta?.demoMode === true && rootMeta?.dataMode !== 'mixed');

  let rawItems: unknown[] = [];
  if (root.type === 'FeatureCollection' && Array.isArray(root.features)) {
    rawItems = root.features;
  } else if (root.type === 'Feature') {
    rawItems = [root];
  } else if (typeof root.type === 'string') {
    rawItems = [{ type: 'Feature', geometry: root, properties: {} }];
  } else {
    return { ok: false, error: 'Unsupported GeoJSON structure.' };
  }

  const mapped: RawImportedFeatureInput[] = [];
  let initialDropped = 0;

  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      initialDropped += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const props =
      rec.properties &&
      typeof rec.properties === 'object' &&
      !Array.isArray(rec.properties)
        ? (rec.properties as Record<string, unknown>)
        : {};
    const rawName = props.name ?? props.title ?? props.label ?? `Feature ${i + 1}`;
    const rawDesc = props.description ?? props.notes ?? props.comment;
    const rawTime = props.timestamp ?? props.time ?? props.date;
    mapped.push({
      geometry: rec.geometry,
      name: String(rawName),
      description: typeof rawDesc === 'string' ? rawDesc : undefined,
      timestamp: typeof rawTime === 'string' ? rawTime : undefined,
      simulated: detectFeatureDemoProvenance(props),
    });
  }

  return buildImportedLayerFromItems(mapped, filename, 'geojson', {
    nowIso,
    initialDropped,
    fileContainsDemoData,
  });
}
