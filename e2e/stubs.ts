import { deflateSync } from 'node:zlib';
import type { BrowserContext } from '@playwright/test';

const TILE_SIZE = 256;

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** Flat colour PNG tile. */
function solidTile(red: number, green: number, blue: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(TILE_SIZE, 0);
  header.writeUInt32BE(TILE_SIZE, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + TILE_SIZE * 3);
  for (let x = 0; x < TILE_SIZE; x++) row.set([red, green, blue], 1 + x * 3);
  const pixels = Buffer.concat(Array.from({ length: TILE_SIZE }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// In terrarium encoding (128, 0, 0) is sea level.
const ELEVATION_TILE = solidTile(128, 0, 0);
const IMAGERY_TILE = solidTile(58, 90, 64);

export interface NetworkLog {
  /** Elevation tiles requested so far. */
  elevation: number;
  /** External URLs that no stub covers: any entry fails the test. */
  unexpected: string[];
}

/** Serves every non-local request from memory so the suite never needs the internet. */
export async function stubExternalNetwork(context: BrowserContext): Promise<NetworkLog> {
  const log: NetworkLog = { elevation: 0, unexpected: [] };
  const headers = { 'access-control-allow-origin': '*' };

  await context.route(
    (url) => !['localhost', '127.0.0.1'].includes(url.hostname),
    async (route) => {
      const url = new URL(route.request().url());

      if (url.hostname === 'tiles.openfreemap.org') {
        if (url.pathname === '/planet') {
          return route.fulfill({
            headers,
            json: {
              tilejson: '3.0.0',
              tiles: ['https://tiles.openfreemap.org/stub/{z}/{x}/{y}.pbf'],
              minzoom: 0,
              maxzoom: 14,
              attribution: 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap',
            },
          });
        }
        // An empty protobuf is a valid empty vector tile or glyph range.
        return route.fulfill({
          headers,
          contentType: 'application/x-protobuf',
          body: Buffer.alloc(0),
        });
      }
      if (url.hostname === 'elevation-tiles-prod.s3.amazonaws.com') {
        log.elevation += 1;
        return route.fulfill({ headers, contentType: 'image/png', body: ELEVATION_TILE });
      }
      if (url.hostname.endsWith('arcgis.com') && url.pathname.includes('/tile/')) {
        return route.fulfill({ headers, contentType: 'image/png', body: IMAGERY_TILE });
      }

      log.unexpected.push(url.href);
      return route.abort();
    },
  );
  return log;
}
