import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LayerDescriptor } from '@openargos/shared';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { TelemetryClient } from '../services/wsClient';

const SAMPLE_LAYER: LayerDescriptor = {
  id: 'custom-satellites',
  name: 'LEO Satellites',
  description: 'Dynamic community layer',
  category: 'space',
  transport: 'stream',
  attribution: { name: 'Open TLE', url: 'https://example.org', license: 'MIT' },
  capabilities: {
    supportsBbox: false,
    supportsTrails: true,
    supportsDetailFetch: false,
    supportsDemoMode: true,
  },
  filters: [],
  styleHint: { color: '#c084fc', icon: 'satellite', showTrailOnSelect: true },
  health: { status: 'demo', lastUpdated: new Date().toISOString(), entityCount: 5 },
};

class MockWebSocket {
  static OPEN = 1;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.OPEN;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;

  constructor(public readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe('useWorkbenchStore & TelemetryClient', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    useWorkbenchStore.setState({
      layers: [],
      enabledLayers: {},
      layerData: {},
      layerFilters: {},
      demoMode: false,
      lastError: null,
      wsStatus: 'disconnected',
    });
  });

  it('dynamically hydrates enabledLayers and enforces demoMode when any layer is demo', () => {
    useWorkbenchStore.getState().setCatalog([SAMPLE_LAYER], false);
    const state = useWorkbenchStore.getState();
    expect(state.enabledLayers['custom-satellites']).toBe(true);
    expect(state.demoMode).toBe(true);
  });

  it('subscribes exactly once on layers:catalog, unsubscribes on toggle off, and rejects invalid WS frames', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockFetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });

    const client = new TelemetryClient({
      wsUrl: 'ws://localhost:4000/ws',
      apiUrl: 'http://localhost:4000',
      WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    client.start();
    const ws = MockWebSocket.instances[0]!;

    // Trigger onopen: must NOT send subscribe before layers:catalog
    ws.onopen?.();
    expect(ws.sent).toHaveLength(0);

    // Server sends catalog -> single subscribe sent
    ws.onmessage?.({
      data: JSON.stringify({
        type: 'layers:catalog',
        demoMode: true,
        layers: [SAMPLE_LAYER],
      }),
    });
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      type: 'subscribe',
      layerIds: ['custom-satellites'],
    });

    // Toggle layer OFF -> sends unsubscribe
    useWorkbenchStore.getState().toggleLayer('custom-satellites');
    expect(ws.sent).toHaveLength(2);
    expect(JSON.parse(ws.sent[1]!)).toEqual({
      type: 'unsubscribe',
      layerIds: ['custom-satellites'],
    });

    // Toggle layer ON -> sends subscribe
    useWorkbenchStore.getState().toggleLayer('custom-satellites');
    expect(ws.sent).toHaveLength(3);
    expect(JSON.parse(ws.sent[2]!)).toEqual({
      type: 'subscribe',
      layerIds: ['custom-satellites'],
    });

    // Invalid WS payload is rejected safely by Zod
    ws.onmessage?.({ data: JSON.stringify({ type: 'layer:snapshot', invalid: true }) });
    expect(warnSpy).toHaveBeenCalled();

    client.dispose();
    warnSpy.mockRestore();
  });

  it('invokes globalThis.fetch without Illegal invocation when fetchImpl is omitted (R1)', async () => {
    const originalFetch = globalThis.fetch;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const strictWindowFetch = vi.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ demoMode: true, layers: [SAMPLE_LAYER] }),
      } as Response);
    });

    globalThis.fetch = strictWindowFetch as unknown as typeof fetch;

    try {
      const client = new TelemetryClient({
        wsUrl: 'ws://localhost:4000/ws',
        apiUrl: 'http://localhost:4000',
        WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
      });

      client.start();
      await vi.waitFor(() => {
        expect(useWorkbenchStore.getState().layers).toHaveLength(1);
      });

      expect(strictWindowFetch).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
      client.dispose();
    } finally {
      globalThis.fetch = originalFetch;
      warnSpy.mockRestore();
    }
  });
});
