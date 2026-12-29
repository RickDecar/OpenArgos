import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  computeShadow,
  destinationPoint,
  getSolarEvents,
  getSolarPosition,
} from '../features/chronolocation/solar';
import { buildOverlay } from '../features/chronolocation/shadowOverlay';
import { ChronolocationPanel } from '../features/chronolocation/ChronolocationPanel';
import { useChronoStore } from '../features/chronolocation/useChronoStore';

describe('solar geometry', () => {
  it('matches the London summer solstice noon sun (due south, about 62 degrees)', () => {
    const sun = getSolarPosition(new Date('2026-06-21T12:02:00Z'), 51.5, -0.12);
    expect(sun.altitudeDeg).toBeGreaterThan(61);
    expect(sun.altitudeDeg).toBeLessThan(63);
    expect(Math.abs(sun.azimuthDeg - 180)).toBeLessThan(2);
  });

  it('puts the June sunrise in the north-east', () => {
    const { sunrise } = getSolarEvents('2026-06-21', 51.5, -0.12);
    const azimuth = getSolarPosition(sunrise!, 51.5, -0.12).azimuthDeg;
    expect(azimuth).toBeGreaterThan(40);
    expect(azimuth).toBeLessThan(60);
  });

  it('reports the local day far from Greenwich', () => {
    const { sunrise, sunset } = getSolarEvents('2026-03-20', 35.7, 139.7);
    expect(sunrise!.toISOString().slice(0, 13)).toBe('2026-03-19T20');
    expect(sunset!.toISOString().slice(0, 13)).toBe('2026-03-20T08');
  });

  it('handles midnight sun and polar night', () => {
    expect(getSolarEvents('2026-06-21', 78.2, 15.6).polar).toBe('midnight-sun');
    expect(getSolarEvents('2026-12-21', 78.2, 15.6).polar).toBe('polar-night');
    expect(getSolarEvents('2026-03-20', 78.2, 15.6).polar).toBeNull();
  });

  it('computes, caps and suppresses shadows', () => {
    expect(computeShadow(10, { azimuthDeg: 90, altitudeDeg: 45 })).toMatchObject({
      bearingDeg: 270,
      capped: false,
    });
    expect(
      computeShadow(10, { azimuthDeg: 90, altitudeDeg: 45 })!.lengthMeters,
    ).toBeCloseTo(10, 6);
    const low = computeShadow(10, { azimuthDeg: 90, altitudeDeg: 0.01 })!;
    expect(low.capped).toBe(true);
    expect(low.lengthMeters).toBeLessThan(600);
    expect(computeShadow(10, { azimuthDeg: 0, altitudeDeg: -3 })).toBeNull();
    expect(computeShadow(0, { azimuthDeg: 0, altitudeDeg: 30 })).toBeNull();
  });

  it('keeps longitude continuous across the antimeridian', () => {
    const [lon, lat] = destinationPoint(179.999, 0, 90, 1000);
    expect(lon).toBeGreaterThan(180);
    expect(lat).toBeCloseTo(0, 6);
  });

  it('draws no sun or shadow lines at night', () => {
    const kinds = buildOverlay(
      { lon: 0, lat: 40 },
      Date.parse('2026-03-20T00:00:00Z'),
      10,
      100,
    ).features.map((f) => f.properties?.kind);
    expect(kinds).not.toContain('sun');
    expect(kinds).not.toContain('shadow');
    expect(kinds).toContain('sunrise');
  });
});

describe('ChronolocationPanel', () => {
  beforeEach(() => {
    useChronoStore.setState({
      target: { lon: 0, lat: 40 },
      timeMs: Date.parse('2026-03-20T12:00:00Z'),
      objectHeightMeters: 20,
    });
  });

  it('updates the instant from the slider and reports no shadow at night', () => {
    render(<ChronolocationPanel />);
    expect(screen.getByText(/Time 12:00 UTC/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Time of day (UTC)'), {
      target: { value: '0' },
    });
    expect(useChronoStore.getState().timeMs).toBe(Date.parse('2026-03-20T00:00:00Z'));
    expect(screen.getByText('No shadow')).toBeInTheDocument();
  });

  it('ignores an emptied date field', () => {
    render(<ChronolocationPanel />);
    fireEvent.change(screen.getByLabelText('Date (UTC)'), { target: { value: '' } });
    expect(useChronoStore.getState().timeMs).toBe(Date.parse('2026-03-20T12:00:00Z'));
  });
});
