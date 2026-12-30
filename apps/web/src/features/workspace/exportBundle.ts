import {
  APP_VERSION,
  investigationBundleSchema,
  safeJsonParse,
  sanitizePlainText,
  MAX_SESSION_NAME,
  type InvestigationBundle,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { buildExportGeoJson, formatUtcFileStamp } from '../export/exportGeoJson';
import { captureCurrentWorkspaceSnapshot, useWorkspaceStore } from './useWorkspaceStore';

/**
 * Builds a portable, strictly typed OpenArgos Investigation Bundle containing
 * workspace state, annotations, ruler, local imported layers, and an honest
 * telemetry summary (preserving DEMO/MIXED/LIVE provenance).
 */
export async function buildInvestigationBundle(
  sessionName?: string,
  now = new Date(),
): Promise<InvestigationBundle> {
  const geo = await buildExportGeoJson(now);
  const workspace = captureCurrentWorkspaceSnapshot();
  const importedLayers = useWorkspaceStore.getState().importedLayers;
  const wb = useWorkbenchStore.getState();

  const hasDemoImport = importedLayers.some((l) => l.containsDemoData);
  const dataMode: 'demo' | 'mixed' | 'live' =
    geo.metadata.dataMode === 'live' && hasDemoImport ? 'mixed' : geo.metadata.dataMode;
  const demoMode = dataMode !== 'live' || wb.demoMode;

  const cleanSessionName = sessionName
    ? sanitizePlainText(sessionName, MAX_SESSION_NAME) || undefined
    : undefined;

  const candidate: InvestigationBundle = {
    schemaVersion: 1,
    type: 'openargos-investigation-bundle',
    metadata: {
      generator: `OpenArgos v${APP_VERSION}`,
      exportedAt: now.toISOString(),
      ...(cleanSessionName ? { sessionName: cleanSessionName } : {}),
      demoMode,
      dataMode,
    },
    workspace,
    importedLayers,
    telemetrySummary: {
      featureCount: geo.metadata.featureCount,
      demoMode,
      dataMode,
      exportedAt: geo.metadata.exportedAt,
      sources: geo.metadata.sources.slice(0, 64).map((s) => ({
        id: s.id,
        name: s.name.slice(0, 120),
        status: s.status,
        simulated: s.simulated,
        attribution: s.attribution.name.slice(0, 160),
      })),
    },
  };

  return investigationBundleSchema.parse(candidate);
}

/** Triggers a browser download of the Investigation Bundle (.json). */
export async function downloadInvestigationBundle(
  sessionName?: string,
): Promise<{ filename: string; layerCount: number }> {
  const now = new Date();
  const bundle = await buildInvestigationBundle(sessionName, now);
  const filename = `openargos-bundle-${formatUtcFileStamp(now)}.json`;
  const blob = new Blob([JSON.stringify(bundle, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { filename, layerCount: bundle.importedLayers.length };
}

/** Strictly parses and validates an untrusted Investigation Bundle JSON payload. */
export function parseInvestigationBundle(
  rawText: string,
): { ok: true; bundle: InvestigationBundle } | { ok: false; error: string } {
  const safe = safeJsonParse(rawText);
  if (!safe.ok) return safe;
  const parsed = investigationBundleSchema.safeParse(safe.value);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'Invalid or unsupported OpenArgos investigation bundle.',
    };
  }
  return { ok: true, bundle: parsed.data };
}

/** Quick structural check to distinguish an investigation bundle JSON from a GeoJSON layer. */
export function looksLikeInvestigationBundle(rawText: string): boolean {
  return /"type"\s*:\s*"openargos-investigation-bundle"/.test(rawText.slice(0, 2048));
}
