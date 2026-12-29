import { describe, expect, it } from 'vitest';
import { TtlCache } from '../cache/ttl-cache.js';
import {
  AdsbAviationProvider,
  normalizeOpenSkyVector,
} from '../providers/opensky/adsb.provider.js';
import {
  AisMaritimeProvider,
  normalizeAisPositionMessage,
} from '../providers/ais/ais.provider.js';
import {
  PublicCamerasProvider,
  normalizeCameraRecord,
} from '../providers/cameras/cameras.provider.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('OSINT providers, normalizers, DEMO honesty, and TtlCache', () => {
  it('normalizes valid OpenSky vector fixture and rejects malformed records', () => {
    const valid = normalizeOpenSkyVector([
      'abc123',
      'TEST01 ',
      'Spain',
      1700000000,
      1700000000,
      -3.7,
      40.4,
      10500,
      false,
      230,
      90,
      2.5,
      null,
      10600,
      '1200',
    ]);
    expect(valid).not.toBeNull();
    expect(valid?.properties.label).toBe('TEST01');
    expect(valid?.properties.speedKnots).toBeCloseTo(447.1, 0);

    expect(normalizeOpenSkyVector(null)).toBeNull();
    expect(normalizeOpenSkyVector(['abc123'])).toBeNull();
    expect(
      normalizeOpenSkyVector(['abc123', 'BAD', 'XX', 0, 0, 999, 40, 1000, false, 100, 0]),
    ).toBeNull();
  });

  it('normalizes valid AIS position fixture and rejects malformed payloads', () => {
    const valid = normalizeAisPositionMessage({
      MetaData: { MMSI: 123456789, ShipName: 'TEST SHIP' },
      Message: {
        PositionReport: { Longitude: -5.4, Latitude: 36.0, Sog: 14.5, Cog: 270 },
      },
    });
    expect(valid).not.toBeNull();
    expect(valid?.properties.label).toBe('TEST SHIP');
    expect(valid?.properties.speedKnots).toBe(14.5);

    expect(normalizeAisPositionMessage({})).toBeNull();
    expect(
      normalizeAisPositionMessage({
        MetaData: { MMSI: 1 },
        Message: { PositionReport: { Longitude: NaN, Latitude: 95 } },
      }),
    ).toBeNull();
  });

  it('normalizes valid camera fixture and rejects invalid coordinates', () => {
    const valid = normalizeCameraRecord({
      id: 'cam-1',
      name: 'Test Cam',
      lon: -3.7,
      lat: 40.4,
      cameraType: 'maritime',
      operator: 'Test Operator',
    });
    expect(valid).not.toBeNull();
    expect(valid?.properties.metadata.cameraType).toBe('maritime');

    expect(normalizeCameraRecord({ id: '', name: 'No ID', lon: 0, lat: 0 })).toBeNull();
    expect(
      normalizeCameraRecord({ id: 'c', name: 'Bad Lat', lon: 0, lat: 120 }),
    ).toBeNull();
  });

  it('reports demo status in DEMO_MODE=true and honestly keeps AIS in demo when key is omitted', async () => {
    const demoCtx = { demoMode: true, logger: silentLogger };
    const adsb = new AdsbAviationProvider();
    const ais = new AisMaritimeProvider();
    const cams = new PublicCamerasProvider();

    await adsb.initialize(demoCtx);
    await ais.initialize(demoCtx);
    await cams.initialize(demoCtx);

    expect((await adsb.healthCheck()).status).toBe('demo');
    expect((await ais.healthCheck()).status).toBe('demo');
    expect((await cams.healthCheck()).status).toBe('demo');

    // In live mode without AISSTREAM_API_KEY, AIS stays honestly in 'demo' while public cameras switch to 'ok'
    const liveCtx = { demoMode: false, logger: silentLogger };
    await ais.initialize(liveCtx);
    await cams.initialize(liveCtx);
    expect((await ais.healthCheck()).status).toBe('demo');
    expect((await cams.healthCheck()).status).toBe('ok');
  });

  it('applies declarative filters on AIS (vesselType, minSpeed) and PublicCameras (cameraType)', async () => {
    const ctx = { demoMode: true, logger: silentLogger };
    const ais = new AisMaritimeProvider();
    const cams = new PublicCamerasProvider();

    const fastPatrols = await ais.fetchSnapshot(
      { filters: { vesselType: 'patrol', minSpeed: 20 } },
      ctx,
    );
    expect(fastPatrols.features.length).toBeGreaterThan(0);
    expect(
      fastPatrols.features.every(
        (f) =>
          f.properties.metadata.vesselType === 'patrol' &&
          (f.properties.speedKnots ?? 0) >= 20,
      ),
    ).toBe(true);

    const weatherCams = await cams.fetchSnapshot(
      { filters: { cameraType: 'weather' } },
      ctx,
    );
    expect(weatherCams.features).toHaveLength(1);
    expect(weatherCams.features[0]?.properties.metadata.cameraType).toBe('weather');
  });

  it('prunes expired keys and enforces maxEntries in TtlCache', async () => {
    const cache = new TtlCache<string>(20, 2);
    cache.set('a', '1');
    cache.set('b', '2');
    cache.set('c', '3'); // evicts oldest when full
    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBeUndefined();

    await new Promise((r) => setTimeout(r, 30));
    expect(cache.prune()).toBe(2);
    expect(cache.size).toBe(0);
  });
});
