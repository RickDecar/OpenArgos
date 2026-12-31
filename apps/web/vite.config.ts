import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  fs.readFileSync(path.resolve(currentDir, 'package.json'), 'utf8'),
) as { version: string };

/**
 * Injects the exact Vite entry bundle assets (JS/CSS referenced by dist/index.html)
 * and a build-content-derived CACHE_NAME into dist/sw.js so first-visit offline reloads
 * render the full UI and new builds automatically purge stale caches (I1, m1).
 */
function openargosPwaPrecachePlugin(): Plugin {
  let outDir = path.resolve(currentDir, 'dist');
  return {
    name: 'openargos-pwa-precache',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const indexPath = path.join(outDir, 'index.html');
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(indexPath) || !fs.existsSync(swPath)) return;

      const html = fs.readFileSync(indexPath, 'utf8');
      const assetUrls = new Set<string>([
        '/',
        '/index.html',
        '/manifest.webmanifest',
        '/favicon.svg',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
      ]);
      // Precache ALL emitted JS/CSS chunks in dist/assets (including lazy offline tools:
      // Sun & Shadow, geodesic ruler, annotations, local import overlay, exports, shortcuts)
      // excluding only `hls-*.js` (~600 KB, strictly for live network HLS video streaming).
      const assetsDir = path.join(outDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        for (const entry of fs.readdirSync(assetsDir)) {
          if (!/\.(js|css)$/.test(entry)) continue;
          if (/^hls-/.test(entry)) continue;
          assetUrls.add(`/assets/${entry}`);
        }
      }

      const precacheList = Array.from(assetUrls).sort();
      const buildHash = crypto
        .createHash('sha256')
        .update(html)
        .update(precacheList.join('\n'))
        .digest('hex')
        .slice(0, 10);
      const cacheName = `openargos-shell-${pkg.version}-${buildHash}`;

      let sw = fs.readFileSync(swPath, 'utf8');
      sw = sw.replace(
        /const CACHE_NAME = '[^']+';/,
        `const CACHE_NAME = '${cacheName}';`,
      );
      sw = sw.replace(
        /const APP_SHELL_URLS = \[[\s\S]*?\];/,
        `const APP_SHELL_URLS = ${JSON.stringify(precacheList, null, 2)};`,
      );
      fs.writeFileSync(swPath, sw, 'utf8');
    },
  };
}

export default defineConfig({
  envDir: path.resolve(currentDir, '../..'),
  plugins: [react(), tailwindcss(), openargosPwaPrecachePlugin()],
  resolve: {
    alias: {
      '@openargos/shared': path.resolve(currentDir, '../../packages/shared/src/index.ts'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/maplibre-gl')) return 'vendor-maplibre';
          if (id.includes('node_modules/react') || id.includes('node_modules/zustand')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/zod')) return 'vendor-zod';
          if (id.includes('node_modules/lucide-react')) return 'vendor-icons';
          if (id.includes('node_modules/suncalc')) return 'vendor-suncalc';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
  },
});
