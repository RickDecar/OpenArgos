export interface RawOverpassCableWay {
  type: 'way';
  id: number;
  tags: Record<string, string>;
  geometry: Array<{ lat: number; lon: number }>;
}

/**
 * Clearly synthetic offline demo submarine cable corridors (`DEMO_MODE=true`).
 * Zero real commercial cable coordinates or external URLs.
 */
export function buildDemoSubmarineCables(): RawOverpassCableWay[] {
  return [
    {
      type: 'way',
      id: 900001,
      tags: {
        name: 'SIM-CABLE-ATL-01 (Lisbon–New York Demo)',
        operator: 'Synthetic Demo Consortium',
        'communication:submarine_cable': 'yes',
        ref: 'SIM-ATL-1',
      },
      geometry: [
        { lat: 38.71, lon: -9.14 },
        { lat: 39.2, lon: -24.0 },
        { lat: 40.1, lon: -44.0 },
        { lat: 40.5, lon: -61.0 },
        { lat: 40.62, lon: -73.98 },
      ],
    },
    {
      type: 'way',
      id: 900002,
      tags: {
        name: 'SIM-CABLE-MED-01 (Marseille–Alexandria Demo)',
        operator: 'Synthetic Demo Consortium',
        'communication:submarine_cable': 'yes',
        ref: 'SIM-MED-1',
      },
      geometry: [
        { lat: 43.29, lon: 5.36 },
        { lat: 39.8, lon: 9.8 },
        { lat: 36.4, lon: 15.2 },
        { lat: 33.9, lon: 22.8 },
        { lat: 31.21, lon: 29.91 },
      ],
    },
    {
      type: 'way',
      id: 900003,
      tags: {
        name: 'SIM-CABLE-EUR-01 (Bude–Bilbao Demo)',
        operator: 'Synthetic Demo Consortium',
        'seamark:type': 'cable_submarine',
        ref: 'SIM-EUR-1',
      },
      geometry: [
        { lat: 50.83, lon: -4.55 },
        { lat: 48.2, lon: -5.4 },
        { lat: 45.6, lon: -4.2 },
        { lat: 43.35, lon: -3.02 },
      ],
    },
    {
      type: 'way',
      id: 900004,
      tags: {
        name: 'SIM-CABLE-EUR-02 (North Sea Ring Demo)',
        operator: 'Synthetic Demo Consortium',
        'communication:submarine_cable': 'yes',
        ref: 'SIM-EUR-2',
      },
      geometry: [
        { lat: 52.46, lon: 4.55 },
        { lat: 54.1, lon: 3.1 },
        { lat: 55.8, lon: 1.5 },
        { lat: 57.15, lon: -2.08 },
      ],
    },
    {
      type: 'way',
      id: 900005,
      tags: {
        name: 'SIM-CABLE-PAC-01 (Tokyo–Oregon Trans-Pacific Demo)',
        operator: 'Synthetic Demo Consortium',
        'communication:submarine_cable': 'yes',
        ref: 'SIM-PAC-1',
      },
      geometry: [
        { lat: 35.62, lon: 140.42 },
        { lat: 39.0, lon: 164.0 },
        { lat: 41.5, lon: 178.0 },
        { lat: 42.2, lon: -165.0 },
        { lat: 44.1, lon: -142.0 },
        { lat: 45.5, lon: -123.95 },
      ],
    },
    {
      type: 'way',
      id: 900006,
      tags: {
        name: 'SIM-CABLE-AME-01 (Miami–San Juan Demo)',
        operator: 'Synthetic Demo Consortium',
        'communication:submarine_cable': 'yes',
        ref: 'SIM-AME-1',
      },
      geometry: [
        { lat: 25.77, lon: -80.13 },
        { lat: 23.8, lon: -74.5 },
        { lat: 20.9, lon: -69.2 },
        { lat: 18.47, lon: -66.11 },
      ],
    },
  ];
}
