import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  applyLayerFilters,
  clientWsMessageSchema,
  type BoundingBox,
  type FilterValues,
  type ServerWsMessage,
} from '@openargos/shared';
import type { ProviderRegistry } from '../providers/registry.js';

interface ClientSession {
  ws: WebSocket;
  subscribedLayers: Set<string>;
  bbox?: BoundingBox;
  filters: Record<string, FilterValues>;
}

/** Options controlling WebSocket Hub security, compression, and limits. */
export interface TelemetryWsHubOptions {
  demoMode: boolean;
  allowedOrigins: string[];
  maxPayloadBytes?: number;
  enableCompression?: boolean;
}

const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB

/**
 * WebSocket telemetry hub attached to the HTTP server at `/ws`.
 * Enforces Origin allowlists, payload caps, per-client bbox/filter slicing on every tick,
 * and immediate socket termination on graceful shutdown.
 */
export class TelemetryWsHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<ClientSession>();
  private readonly unsubRegistry: () => void;
  private readonly allowedOrigins: Set<string>;
  private readonly demoMode: boolean;

  constructor(
    server: Server,
    private readonly registry: ProviderRegistry,
    options: TelemetryWsHubOptions,
  ) {
    this.demoMode = options.demoMode;
    this.allowedOrigins = new Set(options.allowedOrigins);

    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
      perMessageDeflate:
        options.enableCompression === false
          ? false
          : {
              zlibDeflateOptions: { level: 3 },
              clientNoContextTakeover: true,
              serverNoContextTakeover: true,
              concurrencyLimit: 10,
              threshold: 1024,
            },
      verifyClient: ({ req }, done) => {
        if (!this.isOriginAllowed(req)) {
          done(false, 403, 'Forbidden Origin');
          return;
        }
        done(true);
      },
    });

    this.wss.on('connection', (ws) => {
      void this.handleConnection(ws);
    });

    this.unsubRegistry = this.registry.onEvent((layerId, event) => {
      const now = new Date().toISOString();
      const provider = this.registry.get(layerId);
      const filterDefs = provider?.filters ?? [];

      if (event.type === 'snapshot') {
        for (const client of this.clients) {
          if (
            client.ws.readyState !== WebSocket.OPEN ||
            !client.subscribedLayers.has(layerId)
          ) {
            continue;
          }
          const filteredFeatures = applyLayerFilters(
            event.data.features,
            filterDefs,
            client.filters[layerId],
            client.bbox,
          );
          this.send(client.ws, {
            type: 'layer:snapshot',
            layerId,
            data: { type: 'FeatureCollection', features: filteredFeatures },
            timestamp: now,
          });
        }
      } else if (event.type === 'upsert') {
        for (const client of this.clients) {
          if (
            client.ws.readyState !== WebSocket.OPEN ||
            !client.subscribedLayers.has(layerId)
          ) {
            continue;
          }
          const filteredFeatures = applyLayerFilters(
            event.features,
            filterDefs,
            client.filters[layerId],
            client.bbox,
          );
          if (filteredFeatures.length > 0) {
            this.send(client.ws, {
              type: 'layer:upsert',
              layerId,
              features: filteredFeatures,
              timestamp: now,
            });
          }
        }
      } else if (event.type === 'remove') {
        this.broadcastToSubscribers(layerId, {
          type: 'layer:remove',
          layerId,
          entityIds: event.entityIds,
          timestamp: now,
        });
      } else if (event.type === 'health') {
        this.broadcastAll({
          type: 'layer:health',
          layerId,
          health: event.health,
        });
      }
    });
  }

  private isOriginAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    // Non-browser clients (e.g. CLI/tests) may omit Origin; any browser-sent Origin must match.
    if (!origin) return true;
    if (this.allowedOrigins.has('*')) return true;
    return this.allowedOrigins.has(origin);
  }

  private send(ws: WebSocket, message: ServerWsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private broadcastAll(message: ServerWsMessage): void {
    const payload = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
      }
    }
  }

  private broadcastToSubscribers(layerId: string, message: ServerWsMessage): void {
    const payload = JSON.stringify(message);
    for (const client of this.clients) {
      if (
        client.ws.readyState === WebSocket.OPEN &&
        client.subscribedLayers.has(layerId)
      ) {
        client.ws.send(payload);
      }
    }
  }

  private async handleConnection(ws: WebSocket): Promise<void> {
    const session: ClientSession = {
      ws,
      subscribedLayers: new Set(),
      filters: {},
    };
    this.clients.add(session);

    try {
      const layers = await this.registry.listDescriptors();
      const effectiveDemoMode =
        this.demoMode || layers.some((l) => l.health.status === 'demo');
      this.send(ws, {
        type: 'layers:catalog',
        demoMode: effectiveDemoMode,
        layers,
      });
    } catch (err) {
      this.registry.getContext().logger.error('Failed to send initial layers catalog', {
        error: err instanceof Error ? err.message : String(err),
      });
      this.send(ws, {
        type: 'error',
        code: 'CATALOG_ERROR',
        message: 'Failed to load layers catalog',
      });
    }

    ws.on('message', (raw) => {
      void this.handleMessage(session, raw.toString());
    });

    ws.on('error', (err) => {
      this.registry.getContext().logger.warn('WebSocket client error', {
        error: err.message,
      });
    });

    ws.on('close', () => {
      this.clients.delete(session);
    });
  }

  private async handleMessage(session: ClientSession, raw: string): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      this.send(session.ws, {
        type: 'error',
        code: 'INVALID_JSON',
        message: 'Message must be valid JSON',
      });
      return;
    }

    const parsed = clientWsMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.send(session.ws, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: parsed.error.message,
      });
      return;
    }

    const msg = parsed.data;
    if (msg.type === 'ping') {
      this.send(session.ws, { type: 'pong', timestamp: msg.timestamp });
      return;
    }

    if (msg.type === 'unsubscribe') {
      for (const layerId of msg.layerIds) {
        session.subscribedLayers.delete(layerId);
        delete session.filters[layerId];
      }
      return;
    }

    if (msg.type === 'subscribe') {
      // Viewport bbox applies across subscribed layers; `null` explicitly clears it.
      if (msg.bbox === null) {
        session.bbox = undefined;
      } else if (msg.bbox !== undefined) {
        session.bbox = msg.bbox;
      }
      if (msg.filters) {
        for (const [layerId, layerFilter] of Object.entries(msg.filters)) {
          session.filters[layerId] = layerFilter;
        }
      }

      for (const layerId of msg.layerIds) {
        const provider = this.registry.get(layerId);
        if (!provider) continue;
        session.subscribedLayers.add(layerId);
        try {
          const snapshot = await provider.fetchSnapshot(
            { bbox: session.bbox, filters: session.filters[layerId] },
            this.registry.getContext(),
          );
          this.send(session.ws, {
            type: 'layer:snapshot',
            layerId,
            data: snapshot,
            timestamp: new Date().toISOString(),
          });
        } catch (err) {
          this.registry.getContext().logger.error('WS snapshot fetch failed', {
            layerId,
            error: err instanceof Error ? err.message : String(err),
          });
          this.send(session.ws, {
            type: 'error',
            code: 'PROVIDER_ERROR',
            message: `Failed to fetch snapshot for layer ${layerId}`,
          });
        }
      }
    }
  }

  /**
   * Immediately terminates all open WebSocket connections and closes the server
   * so HTTP `server.close()` completes without hanging on SIGTERM.
   */
  close(): Promise<void> {
    this.unsubRegistry();
    for (const client of this.wss.clients) {
      client.terminate();
    }
    this.clients.clear();

    return new Promise((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
