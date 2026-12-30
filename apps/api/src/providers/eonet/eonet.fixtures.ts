export interface RawDemoEonetEvent {
  id: string;
  title: string;
  closed: null;
  categories: Array<{ id: string; title: string }>;
  sources: Array<{ id: string; url: string }>;
  geometry: Array<{
    date: string;
    type: 'Point';
    coordinates: [number, number];
    magnitudeValue?: number;
    magnitudeUnit?: string;
  }>;
}

/**
 * Deterministic offline natural event fixtures used strictly when `DEMO_MODE=true`.
 * Clearly labelled simulated by the provider and never emitting fake external URLs.
 */
export function buildDemoEonetEvents(nowMs = Date.now()): RawDemoEonetEvent[] {
  const isoAgo = (hours: number) => new Date(nowMs - hours * 3_600_000).toISOString();

  return [
    {
      id: 'demo-fire-iberia',
      title: 'Sierra Morena Brush Fire (Simulated)',
      closed: null,
      categories: [{ id: 'wildfires', title: 'Wildfires' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(1.5),
          type: 'Point',
          coordinates: [-4.62, 38.18],
          magnitudeValue: 420,
          magnitudeUnit: 'hectares',
        },
      ],
    },
    {
      id: 'demo-volcano-etna',
      title: 'Mount Etna Thermal Anomaly (Simulated)',
      closed: null,
      categories: [{ id: 'volcanoes', title: 'Volcanoes' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(3),
          type: 'Point',
          coordinates: [14.9934, 37.751],
        },
      ],
    },
    {
      id: 'demo-storm-atlantic',
      title: 'North Atlantic Extratropical Low (Simulated)',
      closed: null,
      categories: [{ id: 'severeStorms', title: 'Severe Storms' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(2),
          type: 'Point',
          coordinates: [-28.4, 46.2],
          magnitudeValue: 58,
          magnitudeUnit: 'kts',
        },
      ],
    },
    {
      id: 'demo-fire-california',
      title: 'Central Coast Ridge Wildfire (Simulated)',
      closed: null,
      categories: [{ id: 'wildfires', title: 'Wildfires' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(4.5),
          type: 'Point',
          coordinates: [-121.35, 36.12],
          magnitudeValue: 1150,
          magnitudeUnit: 'acres',
        },
      ],
    },
    {
      id: 'demo-volcano-sakurajima',
      title: 'Sakurajima Ash Plume (Simulated)',
      closed: null,
      categories: [{ id: 'volcanoes', title: 'Volcanoes' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(6),
          type: 'Point',
          coordinates: [130.657, 31.585],
        },
      ],
    },
    {
      id: 'demo-ice-weddell',
      title: 'Weddell Sea Tabular Iceberg Drift (Simulated)',
      closed: null,
      categories: [{ id: 'seaLakeIce', title: 'Sea and Lake Ice' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(8),
          type: 'Point',
          coordinates: [-44.2, -62.4],
          magnitudeValue: 185,
          magnitudeUnit: 'km2',
        },
      ],
    },
    {
      id: 'demo-flood-danube',
      title: 'Lower Danube High Water Advisory (Simulated)',
      closed: null,
      categories: [{ id: 'floods', title: 'Floods' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(5),
          type: 'Point',
          coordinates: [25.95, 43.88],
        },
      ],
    },
    {
      id: 'demo-storm-pacific',
      title: 'Western Pacific Tropical Depression (Simulated)',
      closed: null,
      categories: [{ id: 'severeStorms', title: 'Severe Storms' }],
      sources: [],
      geometry: [
        {
          date: isoAgo(2.5),
          type: 'Point',
          coordinates: [136.8, 18.4],
          magnitudeValue: 45,
          magnitudeUnit: 'kts',
        },
      ],
    },
  ];
}
