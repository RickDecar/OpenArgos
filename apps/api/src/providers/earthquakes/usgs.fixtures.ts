/** Raw USGS GeoJSON Feature structure (subset of public Earthquake Hazards feed). */
export interface RawUsgsEarthquakeFeature {
  type: 'Feature';
  id: string;
  geometry: {
    type: 'Point';
    coordinates: [number, number, number];
  };
  properties: {
    mag: number | null;
    place: string | null;
    time: number | null;
    url: string | null;
    felt: number | null;
    alert: string | null;
    status: string | null;
    tsunami: number | null;
    sig: number | null;
    magType: string | null;
    title: string | null;
  };
}

/**
 * Deterministic synthetic seismic fixtures spanning Europe, the Mediterranean, and the Ring of Fire.
 * Clearly marked as simulated DEMO data (never attributed to live USGS bulletins or fake usgs.gov URLs).
 */
export function buildDemoUsgsFeed(nowMs = Date.now()): RawUsgsEarthquakeFeature[] {
  const minsAgo = (m: number) => nowMs - m * 60_000;
  return [
    {
      type: 'Feature',
      id: 'demo-sim-001',
      geometry: { type: 'Point', coordinates: [142.37, 38.32, 34.5] },
      properties: {
        mag: 6.1,
        place: '82 km ESE of Ishinomaki, Japan (Simulated)',
        time: minsAgo(24),
        url: null,
        felt: 184,
        alert: 'yellow',
        status: 'simulated',
        tsunami: 1,
        sig: 620,
        magType: 'mww',
        title: '[DEMO] M 6.1 - 82 km ESE of Ishinomaki, Japan',
      },
    },
    {
      type: 'Feature',
      id: 'demo-sim-002',
      geometry: { type: 'Point', coordinates: [25.43, 36.41, 12.2] },
      properties: {
        mag: 4.8,
        place: '18 km NE of Santorini, Greece (Simulated)',
        time: minsAgo(68),
        url: null,
        felt: 42,
        alert: 'green',
        status: 'simulated',
        tsunami: 0,
        sig: 355,
        magType: 'mb',
        title: '[DEMO] M 4.8 - 18 km NE of Santorini, Greece',
      },
    },
    {
      type: 'Feature',
      id: 'demo-sim-003',
      geometry: { type: 'Point', coordinates: [-3.58, 37.18, 8.4] },
      properties: {
        mag: 3.4,
        place: '6 km W of Granada, Spain (Simulated)',
        time: minsAgo(115),
        url: null,
        felt: 19,
        alert: 'green',
        status: 'simulated',
        tsunami: 0,
        sig: 184,
        magType: 'ml',
        title: '[DEMO] M 3.4 - 6 km W of Granada, Spain',
      },
    },
    {
      type: 'Feature',
      id: 'demo-sim-004',
      geometry: { type: 'Point', coordinates: [14.99, 37.75, 5.1] },
      properties: {
        mag: 4.1,
        place: '12 km NNW of Catania, Italy (Simulated)',
        time: minsAgo(190),
        url: null,
        felt: 27,
        alert: 'green',
        status: 'simulated',
        tsunami: 0,
        sig: 268,
        magType: 'mb',
        title: '[DEMO] M 4.1 - 12 km NNW of Catania, Italy',
      },
    },
    {
      type: 'Feature',
      id: 'demo-sim-005',
      geometry: { type: 'Point', coordinates: [-22.43, 63.88, 4.3] },
      properties: {
        mag: 3.9,
        place: '4 km N of Grindavik, Iceland (Simulated)',
        time: minsAgo(260),
        url: null,
        felt: 11,
        alert: 'green',
        status: 'simulated',
        tsunami: 0,
        sig: 234,
        magType: 'ml',
        title: '[DEMO] M 3.9 - 4 km N of Grindavik, Iceland',
      },
    },
    {
      type: 'Feature',
      id: 'demo-sim-006',
      geometry: { type: 'Point', coordinates: [-122.81, 38.82, 2.1] },
      properties: {
        mag: 2.8,
        place: '7 km NW of The Geysers, CA (Simulated)',
        time: minsAgo(340),
        url: null,
        felt: 4,
        alert: null,
        status: 'simulated',
        tsunami: 0,
        sig: 122,
        magType: 'md',
        title: '[DEMO] M 2.8 - 7 km NW of The Geysers, CA',
      },
    },
    {
      type: 'Feature',
      id: 'demo-sim-007',
      geometry: { type: 'Point', coordinates: [-71.62, -33.04, 41.0] },
      properties: {
        mag: 5.5,
        place: '28 km W of Valparaiso, Chile (Simulated)',
        time: minsAgo(480),
        url: null,
        felt: 93,
        alert: 'green',
        status: 'simulated',
        tsunami: 0,
        sig: 492,
        magType: 'mww',
        title: '[DEMO] M 5.5 - 28 km W of Valparaiso, Chile',
      },
    },
    {
      type: 'Feature',
      id: 'demo-sim-008',
      geometry: { type: 'Point', coordinates: [174.77, -41.29, 26.8] },
      properties: {
        mag: 5.1,
        place: '14 km S of Wellington, New Zealand (Simulated)',
        time: minsAgo(610),
        url: null,
        felt: 64,
        alert: 'green',
        status: 'simulated',
        tsunami: 0,
        sig: 410,
        magType: 'mww',
        title: '[DEMO] M 5.1 - 14 km S of Wellington, New Zealand',
      },
    },
  ];
}
