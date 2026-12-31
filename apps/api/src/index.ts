import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { loadEnv, loadRootDotenv, parseAllowedOrigins } from './config/env.js';
import { createApp } from './app.js';
import { ProviderRegistry, registerCommunityProviders } from './providers/registry.js';
import { AdsbAviationProvider } from './providers/opensky/adsb.provider.js';
import { AisMaritimeProvider } from './providers/ais/ais.provider.js';
import { PublicCamerasProvider } from './providers/cameras/cameras.provider.js';
import { TelemetryWsHub } from './ws/hub.js';

const SHUTDOWN_TIMEOUT_MS = 3000;

async function main(): Promise<void> {
  loadRootDotenv();
  const env = loadEnv();

  const logger = {
    info: (msg: string, meta?: Record<string, unknown>) =>
      console.log(JSON.stringify({ level: 'info', msg, ...meta })),
    warn: (msg: string, meta?: Record<string, unknown>) =>
      console.warn(JSON.stringify({ level: 'warn', msg, ...meta })),
    error: (msg: string, meta?: Record<string, unknown>) =>
      console.error(JSON.stringify({ level: 'error', msg, ...meta })),
  };

  const registry = new ProviderRegistry({
    demoMode: env.DEMO_MODE,
    logger,
  });

  registry.register(
    new AdsbAviationProvider({
      source: env.ADSB_SOURCE,
      defaultBbox: env.ADSB_DEFAULT_BBOX,
      openskyClientId: env.OPENSKY_CLIENT_ID,
      openskyClientSecret: env.OPENSKY_CLIENT_SECRET,
    }),
  );
  registry.register(
    new AisMaritimeProvider({
      apiKey: env.AISSTREAM_API_KEY,
    }),
  );
  registry.register(
    new PublicCamerasProvider({
      catalogPath: env.CAMERAS_CATALOG_PATH,
    }),
  );
  registerCommunityProviders(registry, {
    celestrakCachePath: env.CELESTRAK_CACHE_PATH,
    osmCablesCachePath: env.OSM_CABLES_CACHE_PATH,
  });

  await registry.startAll();

  let wsHub: TelemetryWsHub | null = null;
  const app = createApp(registry, env, {
    getWsClientCount: () => wsHub?.getClientCount() ?? 0,
  });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: env.API_HOST,
      port: env.API_PORT,
    },
    (info) => {
      logger.info('OpenArgos BFF API listening', {
        url: `http://${info.address}:${info.port}`,
        wsUrl: `ws://${info.address}:${info.port}/ws`,
        demoMode: env.DEMO_MODE,
        adsbSource: env.ADSB_SOURCE,
        providers: registry.getAll().map((p) => p.id),
      });
    },
  );

  const httpServer = server as unknown as Server;
  wsHub = new TelemetryWsHub(httpServer, registry, {
    demoMode: env.DEMO_MODE,
    allowedOrigins: parseAllowedOrigins(env.CORS_ORIGIN),
    trustProxy: env.TRUST_PROXY,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down OpenArgos BFF API', { signal });

    const forceTimer = setTimeout(() => {
      logger.warn('Forced exit after shutdown timeout');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    await wsHub.close();
    await registry.stopAll();

    if (typeof httpServer.closeAllConnections === 'function') {
      httpServer.closeAllConnections();
    }

    httpServer.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'Fatal startup error',
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
});
