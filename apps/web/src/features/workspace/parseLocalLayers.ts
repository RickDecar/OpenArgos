import {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_NESTING_DEPTH,
  buildImportedLayerFromItems,
  parseGeoJsonImport,
  type ImportedLayerFormat,
  type ParseImportResult,
  type RawImportedFeatureInput,
} from '@openargos/shared';

function hasUnsafeXmlDeclaration(xml: string): boolean {
  return /<!\s*(DOCTYPE|ENTITY)\b/i.test(xml);
}

function isValidPos(lon: number, lat: number): boolean {
  return (
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function closeRing(ring: Array<[number, number]>): Array<[number, number]> {
  if (ring.length < 3) return ring;
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return [...ring, [first[0], first[1]]];
  }
  return ring;
}

function parseKmlCoordList(raw: string): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (const token of raw.trim().split(/\s+/)) {
    if (!token) continue;
    const parts = token.split(',');
    if (parts.length < 2) continue;
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (isValidPos(lon, lat)) pts.push([lon, lat]);
  }
  return pts;
}

/** Checks XML DOM depth iteratively to prevent deeply nested XML DoS payloads. */
function checkXmlDepth(root: Element, maxDepth: number): boolean {
  const stack: Array<{ el: Element; depth: number }> = [{ el: root, depth: 0 }];
  while (stack.length > 0) {
    const { el, depth } = stack.pop()!;
    if (depth > maxDepth) return false;
    const children = el.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child) stack.push({ el: child, depth: depth + 1 });
    }
  }
  return true;
}

/** Namespace-agnostic direct or descendant element lookup via real DOM tree. */
function elementsByLocalName(parent: ParentNode, localName: string): Element[] {
  const target = localName.toLowerCase();
  const out: Element[] = [];
  const all = parent.querySelectorAll('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el && el.localName.toLowerCase() === target) out.push(el);
  }
  return out;
}

function firstChildText(parent: Element, localName: string): string | undefined {
  const target = localName.toLowerCase();
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child && child.localName.toLowerCase() === target) {
      return child.textContent ?? undefined;
    }
  }
  return undefined;
}

function firstDescendantText(parent: Element, localName: string): string | undefined {
  const found = elementsByLocalName(parent, localName)[0];
  return found?.textContent ?? undefined;
}

function parseXmlDocument(
  rawText: string,
): { ok: true; doc: Document } | { ok: false; error: string } {
  const byteSize = new TextEncoder().encode(rawText).byteLength;
  if (byteSize > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      error: `File exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB local import limit.`,
    };
  }
  if (hasUnsafeXmlDeclaration(rawText)) {
    return {
      ok: false,
      error: 'Unsafe XML declarations (DOCTYPE/ENTITY) are not allowed.',
    };
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawText, 'application/xml');
  if (elementsByLocalName(doc, 'parsererror').length > 0 || !doc.documentElement) {
    return { ok: false, error: 'Malformed XML document.' };
  }
  if (!checkXmlDepth(doc.documentElement, MAX_IMPORT_NESTING_DEPTH)) {
    return {
      ok: false,
      error: `XML nesting depth exceeds maximum allowed (${MAX_IMPORT_NESTING_DEPTH}).`,
    };
  }
  return { ok: true, doc };
}

/** Parses KML files locally using the browser's real DOMParser (never regex XML). */
export function parseKmlDocument(
  rawText: string,
  filename: string,
  nowIso = new Date().toISOString(),
): ParseImportResult {
  const parsed = parseXmlDocument(rawText);
  if (!parsed.ok) return parsed;

  const placemarks = elementsByLocalName(parsed.doc, 'Placemark');
  if (placemarks.length === 0) {
    return { ok: false, error: 'No KML Placemark elements found.' };
  }

  const items: RawImportedFeatureInput[] = [];
  let initialDropped = 0;

  for (let i = 0; i < placemarks.length; i++) {
    const pm = placemarks[i]!;
    const name = firstChildText(pm, 'name')?.trim() || `Placemark ${i + 1}`;
    const description = firstChildText(pm, 'description');
    const timestamp = firstDescendantText(pm, 'when');

    let added = 0;
    for (const ptEl of elementsByLocalName(pm, 'Point')) {
      const coords = parseKmlCoordList(firstDescendantText(ptEl, 'coordinates') ?? '');
      if (coords.length >= 1) {
        items.push({
          geometry: { type: 'Point', coordinates: coords[0]! },
          name,
          description,
          timestamp,
        });
        added += 1;
      }
    }
    for (const lineEl of elementsByLocalName(pm, 'LineString')) {
      const coords = parseKmlCoordList(firstDescendantText(lineEl, 'coordinates') ?? '');
      if (coords.length >= 2) {
        items.push({
          geometry: { type: 'LineString', coordinates: coords },
          name,
          description,
          timestamp,
        });
        added += 1;
      }
    }
    for (const polyEl of elementsByLocalName(pm, 'Polygon')) {
      const outer = elementsByLocalName(polyEl, 'outerBoundaryIs')[0] ?? polyEl;
      const outerRing = closeRing(
        parseKmlCoordList(firstDescendantText(outer, 'coordinates') ?? ''),
      );
      if (outerRing.length >= 4) {
        const rings: Array<Array<[number, number]>> = [outerRing];
        for (const inner of elementsByLocalName(polyEl, 'innerBoundaryIs')) {
          const hole = closeRing(
            parseKmlCoordList(firstDescendantText(inner, 'coordinates') ?? ''),
          );
          if (hole.length >= 4) rings.push(hole);
        }
        items.push({
          geometry: { type: 'Polygon', coordinates: rings },
          name,
          description,
          timestamp,
        });
        added += 1;
      }
    }

    if (added === 0) initialDropped += 1;
  }

  return buildImportedLayerFromItems(items, filename, 'kml', {
    nowIso,
    initialDropped,
  });
}

/** Parses GPX waypoints, tracks, and routes locally using the browser's real DOMParser. */
export function parseGpxDocument(
  rawText: string,
  filename: string,
  nowIso = new Date().toISOString(),
): ParseImportResult {
  const parsed = parseXmlDocument(rawText);
  if (!parsed.ok) return parsed;

  const items: RawImportedFeatureInput[] = [];
  let initialDropped = 0;

  // Waypoints
  const wpts = elementsByLocalName(parsed.doc, 'wpt');
  for (let i = 0; i < wpts.length; i++) {
    const wpt = wpts[i]!;
    const lat = Number(wpt.getAttribute('lat'));
    const lon = Number(wpt.getAttribute('lon'));
    if (!isValidPos(lon, lat)) {
      initialDropped += 1;
      continue;
    }
    items.push({
      geometry: { type: 'Point', coordinates: [lon, lat] },
      name: firstChildText(wpt, 'name')?.trim() || `Waypoint ${i + 1}`,
      description: firstChildText(wpt, 'desc'),
      timestamp: firstChildText(wpt, 'time'),
    });
  }

  // Tracks
  const trks = elementsByLocalName(parsed.doc, 'trk');
  for (let i = 0; i < trks.length; i++) {
    const trk = trks[i]!;
    const name = firstChildText(trk, 'name')?.trim() || `Track ${i + 1}`;
    const description = firstChildText(trk, 'desc');
    const segs = elementsByLocalName(trk, 'trkseg');
    const containers = segs.length > 0 ? segs : [trk];
    let added = 0;
    for (const seg of containers) {
      const coords: Array<[number, number]> = [];
      let firstTime: string | undefined;
      for (const pt of elementsByLocalName(seg, 'trkpt')) {
        const lat = Number(pt.getAttribute('lat'));
        const lon = Number(pt.getAttribute('lon'));
        if (isValidPos(lon, lat)) {
          coords.push([lon, lat]);
          if (!firstTime) firstTime = firstChildText(pt, 'time');
        }
      }
      if (coords.length >= 2) {
        items.push({
          geometry: { type: 'LineString', coordinates: coords },
          name,
          description,
          timestamp: firstTime,
        });
        added += 1;
      }
    }
    if (added === 0) initialDropped += 1;
  }

  // Routes
  const rtes = elementsByLocalName(parsed.doc, 'rte');
  for (let i = 0; i < rtes.length; i++) {
    const rte = rtes[i]!;
    const name = firstChildText(rte, 'name')?.trim() || `Route ${i + 1}`;
    const description = firstChildText(rte, 'desc');
    const coords: Array<[number, number]> = [];
    for (const pt of elementsByLocalName(rte, 'rtept')) {
      const lat = Number(pt.getAttribute('lat'));
      const lon = Number(pt.getAttribute('lon'));
      if (isValidPos(lon, lat)) coords.push([lon, lat]);
    }
    if (coords.length >= 2) {
      items.push({
        geometry: { type: 'LineString', coordinates: coords },
        name,
        description,
      });
    } else {
      initialDropped += 1;
    }
  }

  return buildImportedLayerFromItems(items, filename, 'gpx', {
    nowIso,
    initialDropped,
  });
}

/** Auto-detects and parses local GeoJSON, KML, or GPX files 100% client-side. */
export function parseLocalAnalystFile(
  rawText: string,
  filename: string,
  formatHint?: ImportedLayerFormat,
  nowIso = new Date().toISOString(),
): ParseImportResult {
  const byteSize = new TextEncoder().encode(rawText).byteLength;
  if (byteSize > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      error: `File exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB local import limit.`,
    };
  }

  const lower = filename.toLowerCase();
  const trimmed = rawText.trimStart();
  const format: ImportedLayerFormat | null =
    formatHint ??
    (lower.endsWith('.kml')
      ? 'kml'
      : lower.endsWith('.gpx')
        ? 'gpx'
        : lower.endsWith('.geojson') || lower.endsWith('.json')
          ? 'geojson'
          : trimmed.startsWith('{')
            ? 'geojson'
            : /<kml\b/i.test(trimmed)
              ? 'kml'
              : /<gpx\b/i.test(trimmed)
                ? 'gpx'
                : null);

  if (format === 'geojson') return parseGeoJsonImport(rawText, filename, nowIso);
  if (format === 'kml') return parseKmlDocument(rawText, filename, nowIso);
  if (format === 'gpx') return parseGpxDocument(rawText, filename, nowIso);

  return { ok: false, error: 'Unsupported file format. Use GeoJSON, KML, or GPX.' };
}
