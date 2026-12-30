import type { OmmRecord } from './celestrak.provider.js';

/** [name, NORAD id, mean motion rev/day, inclination, RAAN, mean anomaly, eccentricity] */
const DEMO_ORBITS: ReadonlyArray<
  readonly [string, number, number, number, number, number, number]
> = [
  ['Orbital Station Alpha', 90001, 15.5, 51.6, 20, 10, 0.0004],
  ['Orbital Station Beta', 90002, 15.6, 41.5, 140, 200, 0.0006],
  ['Earth Observer 1', 90003, 14.57, 98.2, 60, 90, 0.0012],
  ['Earth Observer 2', 90004, 14.2, 98.7, 250, 300, 0.001],
  ['Relay LEO 7', 90005, 13.45, 53, 310, 45, 0.0002],
  ['Science Probe 3', 90006, 14.9, 28.5, 95, 170, 0.003],
  ['Navigator MEO 1', 90007, 2.0056, 55, 30, 0, 0.005],
  ['Navigator MEO 2', 90008, 2.0056, 55, 150, 120, 0.004],
  ['Geo Comms 1', 90009, 1.00271, 0.05, 80, 40, 0.0002],
  ['Geo Weather 2', 90010, 1.00271, 0.08, 80, 160, 0.0001],
];

/**
 * Synthetic, deterministic orbital elements for `DEMO_MODE=true`. The names and
 * catalog numbers are fictitious so they can never be mistaken for real objects.
 */
export function buildDemoElements(nowMs: number): OmmRecord[] {
  const epochMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
  const epoch = new Date(epochMs).toISOString().replace('Z', '');
  return DEMO_ORBITS.map(([name, id, motion, inclination, raan, anomaly, ecc]) => ({
    OBJECT_NAME: name,
    OBJECT_ID: `DEMO-${id}`,
    NORAD_CAT_ID: id,
    EPOCH: epoch,
    MEAN_MOTION: motion,
    ECCENTRICITY: ecc,
    INCLINATION: inclination,
    RA_OF_ASC_NODE: raan,
    ARG_OF_PERICENTER: 0,
    MEAN_ANOMALY: anomaly,
    BSTAR: 0,
    MEAN_MOTION_DOT: 0,
    MEAN_MOTION_DDOT: 0,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 1,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: 'U',
  }));
}
