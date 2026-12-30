import type maplibregl from 'maplibre-gl';
import type { LayerStyleHint } from '@openargos/shared';

function loadSvgIcon(
  map: maplibregl.Map,
  name: string,
  svg: string,
  size = 32,
): Promise<void> {
  return new Promise((resolve) => {
    if (map.hasImage(name)) {
      resolve();
      return;
    }
    const img = new Image(size, size);
    img.onload = () => {
      if (!map.hasImage(name)) {
        map.addImage(name, img, { pixelRatio: 2 });
      }
      resolve();
    };
    img.onerror = () => resolve();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

const ICON_SVGS: Record<LayerStyleHint['icon'], string> = {
  plane: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <path d="M16 3 L18.5 11.5 L28 16.5 L28 19 L18.5 16.8 L18.2 24.5 L22 27 L22 29 L16 27.2 L10 29 L10 27 L13.8 24.5 L13.5 16.8 L4 19 L4 16.5 L13.5 11.5 Z"
        fill="#38bdf8" stroke="#020617" stroke-width="1.3" stroke-linejoin="round"/>
    </svg>`,
  ship: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <path d="M16 4 L22 14 L20.5 27 L11.5 27 L10 14 Z"
        fill="#34d399" stroke="#020617" stroke-width="1.5" stroke-linejoin="round"/>
      <circle cx="16" cy="15" r="2.2" fill="#020617"/>
    </svg>`,
  camera: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <circle cx="16" cy="16" r="11" fill="#0f172a" stroke="#f59e0b" stroke-width="2.2"/>
      <rect x="9.5" y="12" width="9.5" height="8" rx="1.6" fill="#f59e0b"/>
      <path d="M19 14.5 L23.5 12 L23.5 20 L19 17.5 Z" fill="#f59e0b"/>
    </svg>`,
  satellite: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <rect x="12" y="12" width="8" height="8" rx="1.5" fill="#c084fc" stroke="#020617" stroke-width="1.4"/>
      <rect x="3" y="13" width="7" height="6" fill="#a855f7" stroke="#020617" stroke-width="1.2"/>
      <rect x="22" y="13" width="7" height="6" fill="#a855f7" stroke="#020617" stroke-width="1.2"/>
    </svg>`,
  hazard: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <path d="M16 4 L28 26 L4 26 Z" fill="#f43f5e" stroke="#020617" stroke-width="1.6" stroke-linejoin="round"/>
      <rect x="15" y="12" width="2" height="7" fill="#020617"/>
      <circle cx="16" cy="22" r="1.4" fill="#020617"/>
    </svg>`,
  flame: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <path d="M16 3 C20 9 25 13 25 19.5 C25 24.8 21 28.5 16 28.5 C11 28.5 7 24.8 7 19.5 C7 15.2 9.6 12.1 12.2 9.5 C12.5 12.2 13.7 13.6 14.9 14.2 C14.5 10.6 14.9 6.6 16 3 Z"
        fill="#fb923c" stroke="#020617" stroke-width="1.5" stroke-linejoin="round"/>
      <path d="M16 14.5 C18.2 17.5 19.8 19.4 19.8 22 C19.8 24.3 18.1 26 16 26 C13.9 26 12.2 24.3 12.2 22 C12.2 19.6 14 17.6 16 14.5 Z"
        fill="#fef08a"/>
    </svg>`,
  aurora: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <circle cx="16" cy="16" r="13" fill="#4ade80" fill-opacity="0.25"/>
      <circle cx="16" cy="16" r="6" fill="#4ade80" stroke="#020617" stroke-width="1.5"/>
    </svg>`,
  cable: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <path d="M4 22 C10 10, 22 22, 28 10" fill="none" stroke="#14b8a6" stroke-width="3.2" stroke-linecap="round"/>
      <circle cx="4" cy="22" r="3" fill="#14b8a6" stroke="#020617" stroke-width="1.3"/>
      <circle cx="28" cy="10" r="3" fill="#14b8a6" stroke="#020617" stroke-width="1.3"/>
    </svg>`,
  dot: `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <circle cx="16" cy="16" r="8" fill="#38bdf8" stroke="#020617" stroke-width="2"/>
    </svg>`,
};

/** Registers procedural SVG icons for all `LayerStyleHint['icon']` values on the MapLibre canvas. */
export async function registerTacticalIcons(map: maplibregl.Map): Promise<void> {
  await Promise.all(
    Object.entries(ICON_SVGS).map(([key, svg]) => loadSvgIcon(map, `icon-${key}`, svg)),
  );
}
