import {
  layersCatalogResponseSchema,
  serverWsMessageSchema,
  type ClientWsMessage,
  type EntityCollection,
  type GeoEntityFeature,
  type ServerWsMessage,
} from '@openargos/shared';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

/** Configuration overrides for `TelemetryClient` (useful in tests). */
export interface TelemetryClientOptions {
  wsUrl?: string;
  apiUrl?: string;
  reconnectDelayMs?: number;
  WebSocketImpl?: typeof WebSocket;
  fetchImpl?: typeof fetch;
}

function getDefaultWsUrl(): string {
  const envUrl = import.meta.env.VITE_WS_URL;
  if (envUrl) return envUrl;
  const host =
    typeof window !== 'undefined' && window.location.hostname
      ? window.location.hostname
      : 'localhost';
  const protocol =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? 'wss:'
      : 'ws:';
  return `${protocol}//${host}:4000/ws`;
}

function getDefaultApiUrl(): string {
  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl) return envUrl;
  const host =
    typeof window !== 'undefined' && window.location.hostname
      ? window.location.hostname
      : 'localhost';
  const protocol =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? 'https:'
      : 'http:';
  return `${protocol}//${host}:4000`;
}

/**
 * Auto-reconnecting telemetry transport client for OpenArgos.
 * Validates every REST & WebSocket boundary with Zod, subscribes once per catalog handshake,
 * and sends `subscribe` / `unsubscribe` deltas when layers are toggled in the store.
 */
export class TelemetryClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubStore: (() => void) | null = null;
  private disposed = false;
  private readonly wsUrl: string;
  private readonly apiUrl: string;
  private readonly reconnectDelayMs: number;
  private readonly WebSocketCtor: typeof WebSocket;
  private readonly fetchFn: typeof fetch;

  constructor(options: TelemetryClientOptions = {}) {
    this.wsUrl = options.wsUrl ?? getDefaultWsUrl();
    this.apiUrl = options.apiUrl ?? getDefaultApiUrl();
    this.reconnectDelayMs = options.reconnectDelayMs ?? 2500;
    this.WebSocketCtor = options.WebSocketImpl ?? WebSocket;
    this.fetchFn =
      options.fetchImpl ??
      ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  }

  /** Starts the client, bootstraps REST catalog metadata, and opens the WebSocket stream. */
  start(): void {
    this.disposed = false;
    this.attachStoreSubscription();
    void this.bootstrapRestCatalog();
    this.connect();
  }

  private attachStoreSubscription(): void {
    this.unsubStore?.();
    this.unsubStore = useWorkbenchStore.subscribe((state, prevState) => {
      if (state.enabledLayers === prevState.enabledLayers) return;

      const toSubscribe: string[] = [];
      const toUnsubscribe: string[] = [];

      const allIds = new Set([
        ...Object.keys(prevState.enabledLayers),
        ...Object.keys(state.enabledLayers),
      ]);

      for (const id of allIds) {
        const wasEnabled = prevState.enabledLayers[id];
        const isEnabled = state.enabledLayers[id];
        if (wasEnabled === isEnabled) continue;
        // Skip initial catalog hydration (handled directly on layers:catalog)
        if (wasEnabled === undefined) continue;

        if (isEnabled) {
          toSubscribe.push(id);
        } else {
          toUnsubscribe.push(id);
        }
      }

      if (toSubscribe.length > 0) {
        this.send({ type: 'subscribe', layerIds: toSubscribe });
      }
      if (toUnsubscribe.length > 0) {
        this.send({ type: 'unsubscribe', layerIds: toUnsubscribe });
      }
    });
  }

  private async bootstrapRestCatalog(): Promise<void> {
    try {
      const res = await this.fetchFn(`${this.apiUrl}/api/layers`);
      if (!res.ok) {
        console.warn(`[OpenArgos] REST catalog returned HTTP ${res.status}`);
        return;
      }
      const raw: unknown = await res.json();
      const parsed = layersCatalogResponseSchema.safeParse(raw);
      if (!parsed.success) {
        console.warn('[OpenArgos] Invalid REST catalog payload', parsed.error.issues);
        useWorkbenchStore
          .getState()
          .setLastError('Received invalid catalog payload from API');
        return;
      }
      useWorkbenchStore.getState().setCatalog(parsed.data.layers, parsed.data.demoMode);
    } catch (err) {
      console.warn(
        '[OpenArgos] REST catalog bootstrap failed; relying on WebSocket retry',
        err,
      );
    }
  }

  private connect(): void {
    if (this.disposed) return;
    useWorkbenchStore.getState().setWsStatus('connecting');

    const ws = new this.WebSocketCtor(this.wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      useWorkbenchStore.getState().setWsStatus('connected');
      useWorkbenchStore.getState().setLastError(null);
      // Do NOT subscribe here; server immediately pushes `layers:catalog` on connect,
      // preventing duplicate subscriptions on initial connect and reconnects.
    };

    ws.onmessage = (event) => {
      let json: unknown;
      try {
        json = JSON.parse(String(event.data));
      } catch (err) {
        console.warn('[OpenArgos] Ignoring non-JSON WebSocket frame', err);
        return;
      }

      const parsed = serverWsMessageSchema.safeParse(json);
      if (!parsed.success) {
        console.warn(
          '[OpenArgos] Invalid WebSocket message rejected',
          parsed.error.issues,
        );
        return;
      }

      this.handleServerMessage(parsed.data as ServerWsMessage);
    };

    ws.onclose = () => {
      useWorkbenchStore.getState().setWsStatus('disconnected');
      if (!this.disposed) {
        this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelayMs);
      }
    };

    ws.onerror = (err) => {
      console.warn('[OpenArgos] WebSocket transport error', err);
      ws.close();
    };
  }

  private handleServerMessage(msg: ServerWsMessage): void {
    const store = useWorkbenchStore.getState();
    switch (msg.type) {
      case 'layers:catalog': {
        store.setCatalog(msg.layers, msg.demoMode);
        const enabled = useWorkbenchStore.getState().enabledLayers;
        const layerIds = msg.layers
          .map((l) => l.id)
          .filter((id) => enabled[id] !== false);
        if (layerIds.length > 0) {
          this.send({ type: 'subscribe', layerIds });
        }
        break;
      }
      case 'layer:snapshot': {
        store.setLayerSnapshot(msg.layerId, msg.data as EntityCollection);
        break;
      }
      case 'layer:upsert': {
        store.upsertLayerFeatures(msg.layerId, msg.features as GeoEntityFeature[]);
        break;
      }
      case 'layer:remove': {
        store.removeLayerEntities(msg.layerId, msg.entityIds);
        break;
      }
      case 'layer:health': {
        store.updateLayerHealth(msg.layerId, msg.health);
        break;
      }
      case 'error': {
        console.warn(`[OpenArgos] Server WS error (${msg.code}): ${msg.message}`);
        store.setLastError(`${msg.code}: ${msg.message}`);
        break;
      }
      default:
        break;
    }
  }

  /** Sends a typed `ClientWsMessage` if the WebSocket is currently open. */
  send(msg: ClientWsMessage): void {
    if (this.ws && this.ws.readyState === this.WebSocketCtor.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  /** Cleanly closes the WebSocket, timers, and Zustand store subscription. */
  dispose(): void {
    this.disposed = true;
    this.unsubStore?.();
    this.unsubStore = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = () => {};
      if (socket.readyState === this.WebSocketCtor.CONNECTING) {
        socket.onopen = () => socket.close();
      } else {
        socket.onopen = null;
        socket.close();
      }
    }
  }
}
