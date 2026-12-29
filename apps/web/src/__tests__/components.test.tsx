import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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
});
