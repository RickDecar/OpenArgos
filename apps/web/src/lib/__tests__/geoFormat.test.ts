import { describe, expect, it } from 'vitest';
import {
  formatCoordDecimal,
  formatCoordDms,
  knotsToKmh,
  metersToFeet,
} from '../geoFormat';

describe('geoFormat utilities', () => {
  it('formats decimal and DMS coordinates with hemisphere indicators', () => {
    expect(formatCoordDecimal(-3.7038, 40.4169)).toBe('40.4169° N, 3.7038° W');
    expect(formatCoordDms(-3.7038, 40.4169)).toContain("40°25'");
    expect(formatCoordDms(-3.7038, 40.4169)).toContain('W');
  });

  it('converts aviation/maritime units accurately', () => {
    expect(metersToFeet(10000)).toBe(32808);
    expect(knotsToKmh(100)).toBe(185);
  });
});
