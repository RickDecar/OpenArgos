import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { useAnnotationStore } from '../features/annotations/useAnnotationStore';
import { useMeasureStore } from '../features/measure/useMeasureStore';
import { useTimelineStore } from '../features/timeline/useTimelineStore';
import { useLocaleStore } from '../i18n/useLocaleStore';
import {
  parseGpxDocument,
  parseKmlDocument,
  parseLocalAnalystFile,
} from '../features/workspace/parseLocalLayers';
import {
  SESSIONS_STORAGE_KEY,
  useWorkspaceStore,
} from '../features/workspace/useWorkspaceStore';
import {
  buildInvestigationBundle,
  parseInvestigationBundle,
} from '../features/workspace/exportBundle';
import { buildExportGeoJson } from '../features/export/exportGeoJson';
import { WorkspacePanel } from '../features/workspace/WorkspacePanel';
import { EntityInspector } from '../features/inspector/EntityInspector';

const SAMPLE_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>Harbor Crane &lt;b&gt;Alpha&lt;/b&gt;</name>
      <description><![CDATA[<script>alert(1)</script>Observed dock crane]]></description>
      <TimeStamp><when>2026-12-30T10:15:00Z</when></TimeStamp>
      <Point><coordinates>-5.35,36.14,0</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Shipping Corridor</name>
      <LineString><coordinates>-5.40,36.10 -5.30,36.15</coordinates></LineString>
    </Placemark>
    <Placemark>
      <name>Restricted Zone</name>
      <Polygon>
        <outerBoundaryIs><LinearRing><coordinates>-5.45,36.05 -5.25,36.05 -5.25,36.20 -5.45,36.20 -5.45,36.05</coordinates></LinearRing></outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;

const SAMPLE_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="OpenArgosTest" xmlns="http://www.topografix.com/GPX/1/1">
  <wpt lat="40.4168" lon="-3.7038"><name>Checkpoint 1</name><desc>Sol square</desc><time>2026-12-30T09:00:00Z</time></wpt>
  <trk><name>Patrol Track</name><trkseg>
    <trkpt lat="40.41" lon="-3.71"><time>2026-12-30T09:05:00Z</time></trkpt>
    <trkpt lat="40.42" lon="-3.70"></trkpt>
  </trkseg></trk>
  <rte><name>Planned Route</name>
    <rtept lat="40.40" lon="-3.72"/>
    <rtept lat="40.43" lon="-3.69"/>
  </rte>
</gpx>`;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  useWorkspaceStore.setState({
    open: false,
    importedLayers: [],
    selectedImportedRef: null,
    sessions: [],
    corruptSessionCount: 0,
    rawInvalidSessionEntries: [],
    storageError: false,
    pendingRestore: null,
  });
  useAnnotationStore.setState({ annotations: [], panelOpen: false, draft: null });
  useMeasureStore.setState({ active: false, points: [] });
  useTimelineStore.getState().reset();
  useLocaleStore.getState().setLocale('en');
  useWorkbenchStore.setState({
    activeMode: 'globe',
    demoMode: true,
    layers: [],
    enabledLayers: {},
    layerData: {},
    selectedRef: null,
  });
});

describe('Workspace local import (DOMParser KML/GPX, security, provenance)', () => {
  it('parses KML and GPX via browser DOMParser with zero network requests and rejects XXE/deep XML', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const kmlRes = parseKmlDocument(SAMPLE_KML, 'gibraltar.kml');
    expect(kmlRes.ok).toBe(true);
    if (!kmlRes.ok) return;
    expect(kmlRes.layer.format).toBe('kml');
    expect(kmlRes.layer.featureCount).toBe(3);
    expect(kmlRes.layer.features[0]?.properties.name).toBe('Harbor Crane Alpha');
    expect(kmlRes.layer.features[0]?.properties.description).toBe('Observed dock crane');
    expect(kmlRes.layer.features[0]?.properties.timestamp).toBe('2026-12-30T10:15:00Z');
    expect(kmlRes.layer.features[1]?.geometry.type).toBe('LineString');
    expect(kmlRes.layer.features[2]?.geometry.type).toBe('Polygon');

    const gpxRes = parseGpxDocument(SAMPLE_GPX, 'patrol.gpx');
    expect(gpxRes.ok).toBe(true);
    if (!gpxRes.ok) return;
    expect(gpxRes.layer.format).toBe('gpx');
    expect(gpxRes.layer.featureCount).toBe(3);
    expect(gpxRes.layer.features[0]?.properties.name).toBe('Checkpoint 1');
    expect(gpxRes.layer.features[1]?.geometry.type).toBe('LineString');
    expect(gpxRes.layer.features[2]?.geometry.type).toBe('LineString');

    const xxe =
      '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><kml><Placemark><Point><coordinates>0,0</coordinates></Point></Placemark></kml>';
    const xxeRes = parseKmlDocument(xxe, 'evil.kml');
    expect(xxeRes.ok).toBe(false);
    if (!xxeRes.ok) expect(xxeRes.error).toMatch(/DOCTYPE|ENTITY/i);

    let deepXml = '<Point><coordinates>0,0</coordinates></Point>';
    for (let i = 0; i < 25; i++) deepXml = `<Folder>${deepXml}</Folder>`;
    const deepRes = parseKmlDocument(`<kml>${deepXml}</kml>`, 'deep.kml');
    expect(deepRes.ok).toBe(false);
    if (!deepRes.ok) expect(deepRes.error).toMatch(/depth/i);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('distinguishes LOCAL IMPORT in EntityInspector and preserves DEMO provenance in GeoJSON export', async () => {
    const demoGeoJson = JSON.stringify({
      type: 'FeatureCollection',
      metadata: { demoMode: true, dataMode: 'demo' },
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-3.7, 40.4] },
          properties: { name: 'Reimported Flight', simulated: true },
        },
      ],
    });
    const parsed = parseLocalAnalystFile(demoGeoJson, 'old-demo.geojson');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.layer.containsDemoData).toBe(true);

    const added = useWorkspaceStore.getState().addImportedLayer(parsed.layer);
    expect(added.ok).toBe(true);

    useWorkspaceStore.getState().selectImportedFeature({
      layerId: parsed.layer.id,
      featureId: parsed.layer.features[0]!.id,
    });
    render(<EntityInspector />);
    expect(screen.getByTestId('imported-feature-inspector')).toBeInTheDocument();
    expect(screen.getByText(/LOCAL IMPORT/)).toBeInTheDocument();
    expect(screen.getByText('DEMO · SIMULATED')).toBeInTheDocument();
    expect(screen.queryByText('HDG')).not.toBeInTheDocument();

    // Even if live demoMode flag is false, a visible DEMO local import keeps GeoJSON marked DEMO!
    useWorkbenchStore.setState({ demoMode: false, layers: [] });
    const exported = await buildExportGeoJson(new Date('2026-12-30T12:00:00.000Z'));
    expect(exported.metadata.demoMode).toBe(true);
    expect(exported.metadata.dataMode).toBe('demo');
    expect(exported.features[0]?.properties?.provenance).toBe('local-import');
    expect(exported.features[0]?.properties?.simulated).toBe(true);
  });

  it('saves/loads sessions, skips corrupt localStorage entries, and prompts Merge/Replace instead of silent overwrite (D3)', () => {
    // Seed corrupt + valid entry in localStorage
    localStorage.setItem(
      SESSIONS_STORAGE_KEY,
      JSON.stringify([{ bad: 'corrupt-entry' }]),
    );
    useWorkspaceStore.getState().reloadSessionsFromStorage();
    expect(useWorkspaceStore.getState().sessions).toHaveLength(0);

    // Add an annotation + local layer and save session A
    useAnnotationStore.getState().replaceAnnotations([
      {
        id: 'note-1',
        kind: 'note',
        point: { lon: 2.35, lat: 48.85 },
        text: 'Paris note',
        createdAt: '2026-12-30T10:00:00.000Z',
      },
    ]);
    const kml = parseKmlDocument(SAMPLE_KML, 'session-a.kml');
    expect(kml.ok).toBe(true);
    if (!kml.ok) return;
    useWorkspaceStore.getState().addImportedLayer(kml.layer);
    const saved = useWorkspaceStore.getState().saveSession('Session A');
    expect(saved.ok).toBe(true);
    const sessionId = useWorkspaceStore.getState().sessions[0]!.id;

    // Now simulate analyst having different active work
    useAnnotationStore.getState().replaceAnnotations([
      {
        id: 'note-2',
        kind: 'note',
        point: { lon: -3.7, lat: 40.4 },
        text: 'Madrid active note',
        createdAt: '2026-12-30T11:00:00.000Z',
      },
    ]);
    useWorkspaceStore.getState().clearImportedLayers();

    // Requesting restore must NOT silently overwrite; it requires Merge/Replace confirmation!
    const res = useWorkspaceStore.getState().requestRestoreSession(sessionId);
    expect(res.status).toBe('confirm_required');
    expect(useAnnotationStore.getState().annotations.map((a) => a.id)).toEqual([
      'note-2',
    ]);

    // Choosing Merge keeps BOTH notes and restores the imported layer
    useWorkspaceStore.getState().confirmPendingRestore('merge');
    expect(useAnnotationStore.getState().annotations.map((a) => a.id)).toEqual([
      'note-2',
      'note-1',
    ]);
    expect(useWorkspaceStore.getState().importedLayers).toHaveLength(1);
  });

  it('exports and atomically re-imports investigation bundles while rejecting untrusted payloads (D4)', async () => {
    const kml = parseKmlDocument(SAMPLE_KML, 'harbor.kml');
    expect(kml.ok).toBe(true);
    if (!kml.ok) return;
    useWorkspaceStore.getState().addImportedLayer(kml.layer);

    const bundle = await buildInvestigationBundle('Harbor Watch');
    expect(bundle.type).toBe('openargos-investigation-bundle');
    expect(bundle.metadata.demoMode).toBe(true);
    expect(bundle.importedLayers).toHaveLength(1);

    // Reject untrusted JSON with __proto__ or extra fields without touching state
    const protoReject = parseInvestigationBundle(
      JSON.stringify(bundle).replace(
        '"schemaVersion":1',
        '"schemaVersion":1,"__proto__":{"x":1}',
      ),
    );
    expect(protoReject.ok).toBe(false);

    const extraReject = parseInvestigationBundle(
      JSON.stringify({ ...bundle, maliciousField: 'https://evil.example' }),
    );
    expect(extraReject.ok).toBe(false);

    // Valid round-trip parse
    const valid = parseInvestigationBundle(JSON.stringify(bundle));
    expect(valid.ok).toBe(true);
  });

  it('renders WorkspacePanel in English & Spanish and handles file upload + confirm dialog', async () => {
    useWorkspaceStore.setState({ open: true });
    const { rerender } = render(<WorkspacePanel />);

    expect(screen.getByText('Workspace & Imports')).toBeInTheDocument();
    expect(screen.getByText(/100% browser-local/i)).toBeInTheDocument();

    const input = screen.getByTestId('workspace-file-input') as HTMLInputElement;
    const file = new File([SAMPLE_KML], 'harbor.kml', {
      type: 'application/vnd.google-earth.kml+xml',
    });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(SAMPLE_KML) });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByTestId('workspace-imported-list')).toHaveTextContent('harbor');
    });

    // Switch to Spanish
    useLocaleStore.getState().setLocale('es');
    rerender(<WorkspacePanel />);
    expect(screen.getByText('Importaciones y Sesiones')).toBeInTheDocument();
    expect(screen.getByText(/100 % local en el navegador/i)).toBeInTheDocument();
  });

  it('clears active filters not in snapshot on restore (I1), rejects 21st session without dropping oldest (I2), fails cleanly on quota full (I3), preserves corrupt entries (m1), and reports kept ruler on merge (m2)', () => {
    // m1: corrupt entry is reported and preserved on subsequent saves
    localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify([{ bad: 'corrupt' }]));
    useWorkspaceStore.getState().reloadSessionsFromStorage();
    expect(useWorkspaceStore.getState().corruptSessionCount).toBe(1);

    // I1: save session with NO filters, activate filter on adsb, restore -> filter cleared
    useWorkbenchStore.setState({ layerFilters: {} });
    const firstSave = useWorkspaceStore.getState().saveSession('Clean Filters');
    expect(firstSave.ok).toBe(true);
    const cleanId = useWorkspaceStore.getState().sessions[0]!.id;

    // Verify m1: corrupt entry still preserved in raw storage alongside the new valid session
    const storedAfterSave = JSON.parse(
      localStorage.getItem(SESSIONS_STORAGE_KEY) ?? '[]',
    ) as unknown[];
    expect(storedAfterSave).toHaveLength(2);

    useWorkbenchStore.getState().setLayerFilter('adsb-aviation', 'onGround', false);
    expect(useWorkbenchStore.getState().layerFilters['adsb-aviation']).toEqual({
      onGround: false,
    });
    const restored = useWorkspaceStore.getState().requestRestoreSession(cleanId);
    expect(restored.status).toBe('applied');
    expect(useWorkbenchStore.getState().layerFilters['adsb-aviation']).toEqual({});

    // m2: merge with existing ruler + incoming ruler reports keptExistingRuler = true
    useMeasureStore.setState({
      active: true,
      points: [
        { lon: -3.7, lat: 40.4 },
        { lon: 2.35, lat: 48.85 },
      ],
    });
    const rulerSave = useWorkspaceStore.getState().saveSession('With Ruler');
    expect(rulerSave.ok).toBe(true);
    const rulerId = useWorkspaceStore.getState().sessions[0]!.id;
    useMeasureStore.setState({
      active: true,
      points: [
        { lon: 0, lat: 51.5 },
        { lon: 1, lat: 52.5 },
      ],
    });
    const req = useWorkspaceStore.getState().requestRestoreSession(rulerId);
    expect(req.status).toBe('confirm_required');
    const mergeRes = useWorkspaceStore.getState().confirmPendingRestore('merge');
    expect(mergeRes.keptExistingRuler).toBe(true);
    expect(useMeasureStore.getState().points[0]).toEqual({ lon: 0, lat: 51.5 });

    // I3: quota full returns ok: false, sets storageError, and does NOT add session in memory
    const countBeforeQuota = useWorkspaceStore.getState().sessions.length;
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const quotaRes = useWorkspaceStore.getState().saveSession('Quota Fail');
    expect(quotaRes).toEqual({
      ok: false,
      reason: 'storage_error',
      omittedImportedLayers: false,
    });
    expect(useWorkspaceStore.getState().storageError).toBe(true);
    expect(useWorkspaceStore.getState().sessions).toHaveLength(countBeforeQuota);
    setItemSpy.mockRestore();

    // I2: fill up to 20 sessions; 21st is rejected without deleting oldest
    while (useWorkspaceStore.getState().sessions.length < 20) {
      const r = useWorkspaceStore
        .getState()
        .saveSession(`Slot ${useWorkspaceStore.getState().sessions.length + 1}`);
      expect(r.ok).toBe(true);
    }
    const oldestId = useWorkspaceStore.getState().sessions.at(-1)!.id;
    const twentyFirst = useWorkspaceStore.getState().saveSession('Session 21');
    expect(twentyFirst).toEqual({
      ok: false,
      reason: 'limit_reached',
      omittedImportedLayers: false,
    });
    expect(useWorkspaceStore.getState().sessions).toHaveLength(20);
    expect(useWorkspaceStore.getState().sessions.at(-1)!.id).toBe(oldestId);
  });
});
