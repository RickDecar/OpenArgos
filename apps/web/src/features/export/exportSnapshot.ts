import { APP_VERSION } from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useWaybackStore } from '../wayback/useWaybackStore';
import { useTimelineStore } from '../timeline/useTimelineStore';
import { useWorkspaceStore } from '../workspace/useWorkspaceStore';
import { formatCoordDecimal } from '../../lib/geoFormat';
import { formatUtcFileStamp } from './exportGeoJson';

export interface SnapshotResult {
  blob: Blob;
  width: number;
  height: number;
  filename: string;
  mapAppearsEmpty: boolean;
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: 'left' | 'right' = 'left',
  accent: 'default' | 'demo' = 'default',
): void {
  ctx.save();
  ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const metrics = ctx.measureText(text);
  const padX = 10;
  const h = 24;
  const w = Math.ceil(metrics.width + padX * 2);
  const boxX = align === 'right' ? x - w : x;

  ctx.fillStyle = accent === 'demo' ? 'rgba(120, 53, 15, 0.92)' : 'rgba(2, 6, 23, 0.88)';
  ctx.strokeStyle =
    accent === 'demo' ? 'rgba(251, 191, 36, 0.85)' : 'rgba(51, 65, 85, 0.9)';
  ctx.lineWidth = 1;
  ctx.fillRect(boxX, y, w, h);
  ctx.strokeRect(boxX, y, w, h);

  ctx.fillStyle = accent === 'demo' ? '#fde68a' : '#e2e8f0';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, boxX + padX, y + h / 2);
  ctx.restore();
}

/** Wraps attribution tokens onto as many lines as needed so no visible source or URL is ever clipped. */
function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  if (maxWidth <= 0) return [text];
  const segments = text.split(' · ');
  const lines: string[] = [];
  let current = '';

  const pushWrapped = (segment: string) => {
    const words = segment.split(' ');
    let line = '';
    for (let word of words) {
      // A URL longer than a whole line is split so no part of it is lost.
      while (ctx.measureText(word).width > maxWidth && word.length > 1) {
        let cut = word.length - 1;
        while (cut > 1 && ctx.measureText(word.slice(0, cut)).width > maxWidth) cut--;
        if (line) lines.push(line);
        lines.push(word.slice(0, cut));
        line = '';
        word = word.slice(cut);
      }
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
  };

  for (const segment of segments) {
    const candidate = current ? `${current} · ${segment}` : segment;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      if (ctx.measureText(segment).width > maxWidth) {
        pushWrapped(segment);
        current = '';
      } else {
        current = segment;
      }
    } else if (!current && ctx.measureText(segment).width > maxWidth) {
      pushWrapped(segment);
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [text];
}

function drawAttributionFooter(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  statusLine: string,
  attributionLine: string,
): void {
  ctx.save();
  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const maxWidth = Math.max(120, width - 24);
  const attrLines = wrapTextLines(ctx, attributionLine, maxWidth);
  const statusLines = wrapTextLines(ctx, statusLine, maxWidth);
  const lineHeight = 16;
  const barH = 12 + (statusLines.length + attrLines.length) * lineHeight;
  const barTop = Math.max(0, height - barH);

  ctx.fillStyle = 'rgba(2, 6, 23, 0.92)';
  ctx.fillRect(0, barTop, width, barH);
  ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.fillRect(0, barTop, width, 1);

  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e2e8f0';
  statusLines.forEach((line, idx) => {
    ctx.fillText(line, 12, barTop + 6 + idx * lineHeight + lineHeight / 2);
  });

  ctx.fillStyle = '#94a3b8';
  attrLines.forEach((line, idx) => {
    const row = statusLines.length + idx;
    ctx.fillText(line, 12, barTop + 6 + row * lineHeight + lineHeight / 2);
  });
  ctx.restore();
}

function isElementTilesLoaded(selector: string): boolean {
  const el = document.querySelector<HTMLElement>(selector);
  return el?.dataset.tilesLoaded === 'true';
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode PNG snapshot'));
    }, 'image/png');
  });
}

/**
 * Composites the active MapLibre WebGL viewport (either Live 3D Globe / Sun & Shadow or the
 * dual-canvas Esri Wayback swipe view) into a non-blank PNG snapshot stamped with UTC time,
 * coordinates, explicit DEMO/MIXED data banner when simulated layers are visible, and complete
 * multi-line legal attribution for every visible source.
 */
export async function captureViewportSnapshot(now = new Date()): Promise<SnapshotResult> {
  const state = useWorkbenchStore.getState();
  const wayback = useWaybackStore.getState();
  const timeline = useTimelineStore.getState();
  const utc = now.toISOString().replace(/\.\d+Z$/, 'Z');
  const coords = formatCoordDecimal(state.cameraPose.lon, state.cameraPose.lat);

  const output = document.createElement('canvas');
  const ctx = output.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');

  let mapAppearsEmpty = false;

  if (state.activeMode === 'wayback') {
    const beforeCanvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="wayback-before"] canvas',
    );
    const afterCanvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="wayback-after"] canvas',
    );
    if (
      !beforeCanvas ||
      !afterCanvas ||
      beforeCanvas.width === 0 ||
      beforeCanvas.height === 0
    ) {
      throw new Error('Wayback canvases are not ready for capture');
    }

    const width = beforeCanvas.width;
    const height = beforeCanvas.height;
    output.width = width;
    output.height = height;

    // Dark base + left ("before") release
    ctx.fillStyle = '#040811';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(beforeCanvas, 0, 0, width, height);

    // Clipped right ("after") release at active swipe percentage
    const swiping = wayback.mode === 'swipe';
    const splitX = swiping ? Math.round(width * (wayback.swipe / 100)) : 0;
    const afterAlpha =
      wayback.mode === 'fade'
        ? wayback.opacity / 100
        : wayback.mode === 'blink' && !wayback.blinkShowAfter
          ? 0
          : 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitX, 0, width - splitX, height);
    ctx.clip();
    ctx.globalAlpha = afterAlpha;
    ctx.drawImage(afterCanvas, 0, 0, width, height);
    ctx.restore();

    mapAppearsEmpty = !(
      isElementTilesLoaded('[data-testid="wayback-before"]') &&
      isElementTilesLoaded('[data-testid="wayback-after"]')
    );

    // Vertical divider line & release date badges
    if (swiping) {
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(Math.max(0, splitX - 1), 0, 2, height);
    }
    if (wayback.beforeDate) drawPill(ctx, `LEFT: ${wayback.beforeDate}`, 12, 12, 'left');
    if (wayback.afterDate)
      drawPill(ctx, `RIGHT: ${wayback.afterDate}`, width - 12, 12, 'right');

    const compareTag =
      wayback.mode === 'fade'
        ? ` FADE ${wayback.opacity}%`
        : wayback.mode === 'blink'
          ? ` BLINK ${wayback.blinkShowAfter ? 'RIGHT' : 'LEFT'}`
          : '';
    drawAttributionFooter(
      ctx,
      width,
      height,
      `OPENARGOS v${APP_VERSION} · WAYBACK${compareTag} · ${coords} · Z ${state.cameraPose.zoom.toFixed(1)} · ${utc}`,
      'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    );
  } else {
    const globeCanvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="globe-viewport"] canvas',
    );
    if (!globeCanvas || globeCanvas.width === 0 || globeCanvas.height === 0) {
      throw new Error('Globe canvas is not ready for capture');
    }

    const width = globeCanvas.width;
    const height = globeCanvas.height;
    output.width = width;
    output.height = height;

    ctx.fillStyle = '#040811';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(globeCanvas, 0, 0, width, height);

    mapAppearsEmpty = !isElementTilesLoaded('[data-testid="globe-viewport"]');

    const visibleLayers = state.layers.filter((l) => state.enabledLayers[l.id] !== false);
    const visibleImported = useWorkspaceStore
      .getState()
      .importedLayers.filter((l) => l.visible);
    const demoLayers = visibleLayers.filter((l) => l.health.status === 'demo');
    const demoImports = visibleImported.filter((l) => l.containsDemoData);
    const liveLayers = visibleLayers.filter(
      (l) => l.health.status === 'ok' || l.health.status === 'degraded',
    );
    const hasDemo =
      demoLayers.length > 0 ||
      demoImports.length > 0 ||
      (visibleLayers.length === 0 && state.demoMode);
    const isMixed =
      (demoLayers.length > 0 || demoImports.length > 0) && liveLayers.length > 0;

    const inPlayback =
      state.activeMode === 'globe' &&
      timeline.mode === 'playback' &&
      timeline.cursorMs !== null;
    const playbackUtc =
      inPlayback && timeline.cursorMs !== null
        ? new Date(timeline.cursorMs).toISOString().replace(/\.\d+Z$/, 'Z')
        : null;

    if (hasDemo) {
      drawPill(
        ctx,
        isMixed ? 'MIXED DATA (INCLUDES SIMULATED DEMO)' : 'DEMO DATA (SIMULATED)',
        12,
        12,
        'left',
        'demo',
      );
    }

    if (playbackUtc) {
      drawPill(
        ctx,
        `PLAYBACK · ${playbackUtc} (${timeline.window})`,
        12,
        hasDemo ? 42 : 12,
        'left',
        'demo',
      );
    }

    const modeLabel =
      state.activeMode === 'chronolocation' ? 'SUN & SHADOW' : 'LIVE 3D GLOBE';
    const dataTag = isMixed ? ' · MIXED DATA' : hasDemo ? ' · DEMO DATA' : '';
    const timeTag = playbackUtc
      ? `PLAYBACK ${playbackUtc} (${timeline.window}) · CAPTURED ${utc}`
      : utc;

    // Include EVERY visible source without slicing/dropping any provider
    const sourceLabels = visibleLayers.map((l) =>
      l.health.status === 'demo'
        ? `${l.name} [SIMULATED DEMO] (${l.attribution.name})`
        : l.attribution.name,
    );
    for (const imp of visibleImported) {
      sourceLabels.push(
        imp.containsDemoData
          ? `Local import: ${imp.name} [SIMULATED DEMO]`
          : `Local import: ${imp.name} (local file)`,
      );
    }
    if (state.activeMode === 'chronolocation') {
      sourceLabels.push('OpenArgos SunCalc');
    }
    const terrainActive = state.terrain3dEnabled && state.activeMode === 'globe';
    const basemapLabel = terrainActive
      ? 'Basemap: © OpenFreeMap / © OpenStreetMap contributors · Terrain: AWS Open Data / © Mapzen Joerd (ArcticDEM NSF/NGA, EU-DEM, USGS, ETOPO1, Geoscience Australia, Austria, Canada, INEGI, LINZ, Kartverket, UK EA) https://github.com/tilezen/joerd/blob/master/docs/attribution.md'
      : 'Basemap: © OpenFreeMap / © OpenStreetMap contributors';
    const attributionLine =
      sourceLabels.length > 0
        ? `${basemapLabel} · Layers: ${sourceLabels.join(' · ')}`
        : basemapLabel;

    drawAttributionFooter(
      ctx,
      width,
      height,
      `OPENARGOS v${APP_VERSION}${dataTag} · ${modeLabel} · ${coords} · Z ${state.cameraPose.zoom.toFixed(1)} · ${timeTag}`,
      attributionLine,
    );
  }

  const blob = await canvasToPngBlob(output);
  const filename = `openargos-snapshot-${formatUtcFileStamp(now)}.png`;
  return {
    blob,
    width: output.width,
    height: output.height,
    filename,
    mapAppearsEmpty,
  };
}

/** Captures the active viewport and triggers a PNG download in the browser. */
export async function downloadSnapshot(): Promise<{
  filename: string;
  width: number;
  height: number;
  mapAppearsEmpty: boolean;
}> {
  const result = await captureViewportSnapshot();
  const url = URL.createObjectURL(result.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return {
    filename: result.filename,
    width: result.width,
    height: result.height,
    mapAppearsEmpty: result.mapAppearsEmpty,
  };
}
