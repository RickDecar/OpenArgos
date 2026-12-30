/**
 * Synthetic auroral ovals used strictly when `DEMO_MODE=true`: a ring of
 * `[longitude 0-359, latitude, probability]` samples around each geomagnetic pole.
 */
export function buildDemoAuroraSamples(): Array<[number, number, number]> {
  const samples: Array<[number, number, number]> = [];
  for (let lon = 0; lon < 360; lon += 12) {
    const wave = Math.sin((lon * Math.PI) / 180);
    const probability = Math.round(35 + 25 * Math.abs(wave));
    samples.push([lon, Math.round(67 + 4 * wave), probability]);
    samples.push([lon, Math.round(-67 - 4 * wave), probability - 10]);
  }
  return samples;
}
