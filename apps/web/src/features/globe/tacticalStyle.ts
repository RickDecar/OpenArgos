import type { StyleSpecification } from 'maplibre-gl';

/**
 * Custom dark tactical vector style backed by OpenFreeMap (100% open OSM vector tiles,
 * zero API keys, zero tokens) with native 3D extruded buildings.
 */
export function createTacticalDarkStyle(): StyleSpecification {
  return {
    version: 8,
    name: 'OpenArgos Tactical Dark',
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      openmaptiles: {
        type: 'vector',
        url: 'https://tiles.openfreemap.org/planet',
      },
    },
    sky: {
      'sky-color': '#020617',
      'horizon-color': '#0f172a',
      'fog-color': '#081224',
      'sky-horizon-blend': 0.5,
      'horizon-fog-blend': 0.5,
      'fog-ground-blend': 0.6,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.85, 5, 0.5, 8, 0],
    },
    light: {
      anchor: 'viewport',
      color: '#cbd5e1',
      intensity: 0.45,
      position: [1.5, 180, 35],
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': '#040a14',
        },
      },
      {
        id: 'water',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'water',
        paint: {
          'fill-color': '#061224',
        },
      },
      {
        id: 'landcover',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        paint: {
          'fill-color': '#0b1526',
          'fill-opacity': 0.6,
        },
      },
      {
        id: 'landuse',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landuse',
        paint: {
          'fill-color': '#0e1b30',
          'fill-opacity': 0.55,
        },
      },
      {
        id: 'waterway',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'waterway',
        paint: {
          'line-color': '#0c2745',
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.5, 14, 2.2],
        },
      },
      {
        id: 'boundary-country',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        filter: ['==', ['get', 'admin_level'], 2],
        paint: {
          'line-color': '#1e3a5f',
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 8, 1.5],
          'line-dasharray': [3, 2],
        },
      },
      {
        id: 'roads-minor',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 11,
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'tertiary']]],
        paint: {
          'line-color': '#17253d',
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.5, 16, 2.5],
        },
      },
      {
        id: 'roads-major',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 6,
        filter: [
          'in',
          ['get', 'class'],
          ['literal', ['motorway', 'trunk', 'primary', 'secondary']],
        ],
        paint: {
          'line-color': '#1e3252',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.5, 14, 3.2],
        },
      },
      {
        id: 'buildings-2d',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'building',
        minzoom: 13,
        maxzoom: 14,
        paint: {
          'fill-color': '#16243a',
          'fill-outline-color': '#233857',
          'fill-opacity': 0.7,
        },
      },
      {
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: 'openmaptiles',
        'source-layer': 'building',
        minzoom: 13.5,
        paint: {
          'fill-extrusion-color': [
            'interpolate',
            ['linear'],
            ['coalesce', ['get', 'render_height'], 12],
            0,
            '#132033',
            30,
            '#1d314d',
            80,
            '#29476b',
            180,
            '#38bdf8',
          ],
          'fill-extrusion-height': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13.5,
            0,
            14.2,
            ['coalesce', ['get', 'render_height'], 12],
          ],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.88,
        },
      },
      {
        id: 'place-city',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'capital']]],
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 9, 10, 13],
          'text-transform': 'uppercase',
          'text-letter-spacing': 0.08,
        },
        paint: {
          'text-color': '#7c93b5',
          'text-halo-color': '#040a14',
          'text-halo-width': 1.2,
        },
      },
      {
        id: 'place-country',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        filter: ['==', ['get', 'class'], 'country'],
        maxzoom: 6,
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 1, 9, 5, 12],
          'text-transform': 'uppercase',
          'text-letter-spacing': 0.14,
        },
        paint: {
          'text-color': '#4b6487',
          'text-halo-color': '#040a14',
          'text-halo-width': 1.2,
        },
      },
    ],
  };
}
