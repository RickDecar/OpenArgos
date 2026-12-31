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
  clientIp: string;
  subscribedLayers: Set<string>;
  bbox?: BoundingBox;
  filters: Record<string, FilterValues>;
  msgWindowStartMs: number;
  msgCount: number;
  rateLimitStrikes: number;
}

/** Options controlling WebSocket Hub security, compression, and limits. */
export interface TelemetryWsHubOptions {
  demoMode: boolean;
  allowedOrigins: string[];
  maxPayloadBytes?: number;
  enableCompression?: boolean;
  trustProxy?: boolean;
  maxConnectionsPerIp?: number;
  maxMessagesPerWindow?: number;
  messageWindowMs?: number;
}

const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB
const DEFAULT_MAX_CONNECTIONS_PER_IP = 10;
const DEFAULT_MAX_MESSAGES_PER_WINDOW = 60;
const DEFAULT_MESSAGE_WINDOW_MS = 10_000;

function resolveWsClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const rawXff = req.headers['x-forwarded-for'];
    const xff = Array.isArray(rawXff) ? rawXff.join(',') : rawXff;
    if (xff) {
      const parts = xff
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const rightmost = parts[parts.length - 1];
      if (rightmost) return rightmost.slice(0, 64);
    }
    const rawReal = req.headers['x-real-ip'];
    const realIp = (Array.isArray(rawReal) ? rawReal[0] : rawReal)?.trim();
    if (realIp) return realIp.slice(0, 64);
  }
  return req.socket?.remoteAddress?.trim().slice(0, 64) || 'direct';
}

/**
 * WebSocket telemetry hub attached to the HTTP server at `/ws`.
 * Enforces Origin allowlists, payload caps, per-client bbox/filter slicing on every tick,
 * and immediate socket termination on graceful shutdown.
 */
export class TelemetryWsHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<ClientSession>();
  private readonly connectionsByIp = new Map<string, number>();
  private readonly unsubRegistry: () => void;
  private readonly allowedOrigins: Set<string>;
  private readonly demoMode: boolean;
  private readonly trustProxy: boolean;
  private readonly maxConnectionsPerIp: number;
  private readonly maxMessagesPerWindow: number;
  private readonly messageWindowMs: number;

  constructor(
    server: Server,
    private readonly registry: ProviderRegistry,
    options: TelemetryWsHubOptions,
  ) {
    this.demoMode = options.demoMode;
    this.allowedOrigins = new Set(options.allowedOrigins);
    this.trustProxy = options.trustProxy ?? false;
    this.maxConnectionsPerIp =
      options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP;
    this.maxMessagesPerWindow =
      options.maxMessagesPerWindow ?? DEFAULT_MAX_MESSAGES_PER_WINDOW;
    this.messageWindowMs = options.messageWindowMs ?? DEFAULT_MESSAGE_WINDOW_MS;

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
        if (this.maxConnectionsPerIp > 0) {
          const ip = resolveWsClientIp(req, this.trustProxy);
          const current = this.connectionsByIp.get(ip) ?? 0;
          if (current >= this.maxConnectionsPerIp) {
            done(false, 429, 'Too Many WebSocket Connections');
            return;
          }
        }
        done(true);
      },
    });

    this.wss.on('connection', (ws, req) => {
      void this.handleConnection(ws, req);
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

  private async handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    const clientIp = resolveWsClientIp(req, this.trustProxy);
    const session: ClientSession = {
      ws,
      clientIp,
      subscribedLayers: new Set(),
      filters: {},
      msgWindowStartMs: Date.now(),
      msgCount: 0,
      rateLimitStrikes: 0,
    };
    this.clients.add(session);
    this.connectionsByIp.set(clientIp, (this.connectionsByIp.get(clientIp) ?? 0) + 1);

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
      const prev = this.connectionsByIp.get(clientIp) ?? 1;
      if (prev <= 1) this.connectionsByIp.delete(clientIp);
      else this.connectionsByIp.set(clientIp, prev - 1);
    });
  }

  private async handleMessage(session: ClientSession, raw: string): Promise<void> {
    if (this.maxMessagesPerWindow > 0) {
      const nowMs = Date.now();
      if (nowMs - session.msgWindowStartMs >= this.messageWindowMs) {
        session.msgWindowStartMs = nowMs;
        session.msgCount = 0;
        session.rateLimitStrikes = 0;
      }
      session.msgCount += 1;
      if (session.msgCount > this.maxMessagesPerWindow) {
        session.rateLimitStrikes += 1;
        this.send(session.ws, {
          type: 'error',
          code: 'RATE_LIMITED',
          message: 'WebSocket message rate limit exceeded',
        });
        if (session.rateLimitStrikes >= 5) {
          session.ws.close(1008, 'Rate limit exceeded');
        }
        return;
      }
    }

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

  /** Returns current number of connected WebSocket clients for observability metrics. */
  getClientCount(): number {
    return this.clients.size;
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
    this.connectionsByIp.clear();

    return new Promise((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
