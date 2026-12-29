import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { GeoEntityFeature, LayerDescriptor } from '@openargos/shared';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { LayerPanel } from '../features/layers/LayerPanel';
import { EntityInspector } from '../features/inspector/EntityInspector';
import { CameraFeedModal } from '../features/cameras/CameraFeedModal';

const CAMERA_LAYER: LayerDescriptor = {
  id: 'public-cameras',
  name: 'Public Cameras',
  description: 'Synthetic demo cams',
  category: 'cameras',
  transport: 'static',
  attribution: { name: 'Demo', url: 'https://example.org', license: 'MIT' },
  capabilities: {
    supportsBbox: true,
    supportsTrails: false,
    supportsDetailFetch: true,
    supportsDemoMode: true,
  },
  filters: [
    {
      id: 'cameraType',
      label: 'Feed Type',
      type: 'select',
      field: 'metadata.cameraType',
      options: [
        { value: 'all', label: 'All Feeds' },
        { value: 'city', label: 'City' },
      ],
    },
  ],
  styleHint: { color: '#f59e0b', icon: 'camera' },
  health: { status: 'demo', lastUpdated: new Date().toISOString(), entityCount: 1 },
};

const CAMERA_FEATURE: GeoEntityFeature = {
  type: 'Feature',
  id: 'cam-mad-sol',
  geometry: { type: 'Point', coordinates: [-3.7038, 40.4169] },
  properties: {
    id: 'cam-mad-sol',
    providerId: 'public-cameras',
    category: 'cameras',
    label: 'Madrid — Synthetic Plaza Cam 01',
    timestamp: new Date().toISOString(),
    sourceAttribution: 'OpenArgos Synthetic Cam Directory (DEMO)',
    metadata: {
      cameraId: 'SIM-CAM-001',
      cameraType: 'city',
      operator: 'OpenArgos Synthetic Cam Directory (DEMO)',
      azimuthDeg: 115,
      fovDeg: 78,
      resolution: '1920x1080',
    },
  },
};

describe('Tactical UI components & accessibility', () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      layerPanelOpen: true,
      projection: 'globe',
      buildings3dEnabled: true,
      layers: [CAMERA_LAYER],
      enabledLayers: { 'public-cameras': true },
      layerFilters: {},
      layerData: {
        'public-cameras': { type: 'FeatureCollection', features: [CAMERA_FEATURE] },
      },
      selectedRef: { layerId: 'public-cameras', entityId: 'cam-mad-sol' },
      cameraModalEntity: null,
    });
  });

  it('renders LayerPanel controls with aria-labels and updates projection/buildings store state', () => {
    render(<LayerPanel />);
    expect(screen.getByText('Public Cameras')).toBeInTheDocument();

    const projBtn = screen.getByRole('button', { name: /3D Globe/i });
    fireEvent.click(projBtn);
    expect(useWorkbenchStore.getState().projection).toBe('mercator');

    const bldBtn = screen.getByRole('button', { name: /3D Buildings/i });
    fireEvent.click(bldBtn);
    expect(useWorkbenchStore.getState().buildings3dEnabled).toBe(false);

    const collapseBtn = screen.getByRole('button', {
      name: /Collapse OSINT layers panel/i,
    });
    fireEvent.click(collapseBtn);
    expect(useWorkbenchStore.getState().layerPanelOpen).toBe(false);
  });

  it('renders EntityInspector and opens accessible CameraFeedModal dismissible via Escape', () => {
    render(
      <>
        <EntityInspector />
        <CameraFeedModal />
      </>,
    );

    expect(screen.getByText('Madrid — Synthetic Plaza Cam 01')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Close entity inspector/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Open Live Camera Feed/i }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Escape closes the modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('displays honest UPDATED (server) label, clears stale image immediately on camera switch (R1, R2), and renders HLS', async () => {
    const originalFetch = globalThis.fetch;
    const mockFetch = vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (url.includes('usgs-maunaloa-m3cam')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        });
      }
      return Promise.resolve(
        new Response(new Blob([new Uint8Array([0xff, 0xd8])], { type: 'image/jpeg' }), {
          status: 200,
          headers: {
            'Content-Type': 'image/jpeg',
            'X-Image-Updated': '2026-12-29T17:20:07.000Z',
          },
        }),
      );
    });
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    try {
      const camA: GeoEntityFeature = {
        ...CAMERA_FEATURE,
        id: 'usgs-kilauea-kwcam',
        properties: {
          ...CAMERA_FEATURE.properties,
          id: 'usgs-kilauea-kwcam',
          label: 'Kilauea West Rim',
          metadata: {
            ...CAMERA_FEATURE.properties.metadata,
            streamFormat: 'snapshot',
            sourcePageUrl: 'https://www.usgs.gov/volcanoes/kilauea/webcams',
            proxyMediaPath: '/api/layers/public-cameras/media/usgs-kilauea-kwcam',
            refreshSeconds: 60,
          },
        },
      };

      const camB: GeoEntityFeature = {
        ...CAMERA_FEATURE,
        id: 'usgs-maunaloa-m3cam',
        properties: {
          ...CAMERA_FEATURE.properties,
          id: 'usgs-maunaloa-m3cam',
          label: 'Mauna Loa Southwest Rift',
          metadata: {
            ...CAMERA_FEATURE.properties.metadata,
            streamFormat: 'snapshot',
            sourcePageUrl: 'https://www.usgs.gov/volcanoes/mauna-loa/webcams',
            proxyMediaPath: '/api/layers/public-cameras/media/usgs-maunaloa-m3cam',
            refreshSeconds: 60,
          },
        },
      };

      useWorkbenchStore.setState({ cameraModalEntity: camA });
      const { rerender } = render(<CameraFeedModal />);

      await waitFor(() => {
        expect(
          screen.getByText(/UPDATED \(server\) 2026-12-29 17:20:07 UTC/i),
        ).toBeInTheDocument();
      });
      expect(
        screen.getByAltText(/Public webcam snapshot for Kilauea West Rim/i),
      ).toBeInTheDocument();

      expect(screen.getByRole('link', { name: /Source/i })).toHaveAttribute(
        'href',
        'https://www.usgs.gov/volcanoes/kilauea/webcams',
      );

      // Switch to Camera B (whose fetch stays pending): Camera A's image & timestamp MUST clear immediately (R2)
      useWorkbenchStore.setState({ cameraModalEntity: camB });
      rerender(<CameraFeedModal />);

      expect(screen.getByText('Mauna Loa Southwest Rift')).toBeInTheDocument();
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      expect(screen.queryByText(/2026-12-29 17:20:07/i)).not.toBeInTheDocument();
      expect(screen.getByText(/Loading snapshot/i)).toBeInTheDocument();

      const hlsCam: GeoEntityFeature = {
        ...CAMERA_FEATURE,
        id: 'hls-cam',
        properties: {
          ...CAMERA_FEATURE.properties,
          id: 'hls-cam',
          label: 'Public HLS Harbor',
          metadata: {
            ...CAMERA_FEATURE.properties.metadata,
            streamFormat: 'hls',
            streamUrl: 'https://streams.example.org/harbor.m3u8',
          },
        },
      };

      useWorkbenchStore.setState({ cameraModalEntity: hlsCam });
      rerender(<CameraFeedModal />);
      expect(
        screen.getByLabelText(/Live HLS feed for Public HLS Harbor/i),
      ).toBeInTheDocument();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
