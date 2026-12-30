import type {
  LayerCategory,
  LayerDescriptor,
  LayerFilterDefinition,
} from '@openargos/shared';
import type { Locale } from './messages';

interface LayerTranslation {
  name: string;
  description?: string;
  filters?: Record<
    string,
    {
      label: string;
      options?: Record<string, string>;
    }
  >;
}

const LAYER_TRANSLATIONS_ES: Record<string, LayerTranslation> = {
  'adsb-aviation': {
    name: 'Aviación ADS-B',
    description:
      'Telemetría aérea ADS-B en vivo vía ADSB.lol / OpenSky Network (simulador sintético 1x en DEMO_MODE).',
    filters: {
      callsign: { label: 'Indicativo / ICAO24' },
      minAltitude: { label: 'Altitud mín.' },
    },
  },
  'ais-maritime': {
    name: 'Tráfico Marítimo AIS',
    description:
      'Posiciones marítimas en vivo vía AISStream WebSocket (simulador sintético 1x en DEMO_MODE o sin clave).',
    filters: {
      vesselType: {
        label: 'Tipo de buque',
        options: {
          all: 'Todos los tipos',
          cargo: 'Carga',
          tanker: 'Petrolero / cisterna',
          passenger: 'Pasajeros',
          fishing: 'Pesquero',
          patrol: 'Patrulla / SAR',
        },
      },
      minSpeed: { label: 'Velocidad mín.' },
    },
  },
  'public-cameras': {
    name: 'Cámaras Públicas',
    description:
      'Directorio extensible de cámaras públicas de tráfico, puertos, meteorología y observatorios.',
    filters: {
      cameraType: {
        label: 'Tipo de cámara',
        options: {
          all: 'Todas las cámaras',
          traffic: 'Tráfico',
          maritime: 'Marítima / puerto',
          weather: 'Clima / observatorio',
          city: 'Ciudad / cívica',
        },
      },
    },
  },
  'usgs-earthquakes': {
    name: 'Terremotos USGS (24 h)',
    description: 'Actividad sísmica global pública de las últimas 24 h (USGS GeoJSON).',
    filters: {
      search: { label: 'Región / ID' },
      minMagnitude: { label: 'Magnitud mín.' },
      tsunamiOnly: { label: 'Solo con aviso de tsunami' },
    },
  },
  'celestrak-satellites': {
    name: 'Satélites (TLE/GP)',
    description: 'Posiciones orbitales propagadas con SGP4 desde elementos GP públicos.',
    filters: {
      search: { label: 'Nombre / ID NORAD' },
      orbit: {
        label: 'Órbita',
        options: {
          all: 'Todas las órbitas',
          LEO: 'LEO',
          MEO: 'MEO',
          GEO: 'GEO',
          HEO: 'HEO',
        },
      },
      minAltitudeKm: { label: 'Altitud mín.' },
    },
  },
  'nasa-eonet-events': {
    name: 'Eventos Naturales NASA (EONET)',
    description:
      'Incendios forestales, volcanes, tormentas severas, inundaciones y hielo marino (NASA EONET v3).',
    filters: {
      search: { label: 'Evento / categoría' },
      eventType: {
        label: 'Tipo de evento',
        options: {
          all: 'Todos los eventos',
          wildfires: 'Incendios forestales',
          volcanoes: 'Volcanes',
          severeStorms: 'Tormentas severas',
          seaLakeIce: 'Hielo marino y lacustre',
          floods: 'Inundaciones',
        },
      },
    },
  },
  'noaa-aurora': {
    name: 'Pronóstico de Auroras (NOAA)',
    description: 'Probabilidad auroral a corto plazo según el modelo NOAA SWPC OVATION.',
    filters: {
      minProbability: { label: 'Probabilidad mín.' },
    },
  },
  'osm-submarine-cables': {
    name: 'Cables Submarinos (OSM)',
    description:
      'Cables submarinos de telecomunicaciones en datos abiertos OpenStreetMap (ODbL 1.0 vía Overpass API).',
    filters: {
      search: { label: 'Cable / operador' },
      region: {
        label: 'Región',
        options: {
          all: 'Todas las regiones',
          atlantic: 'Atlántico',
          mediterranean: 'Mediterráneo',
          europe: 'Norte de Europa',
          indo_pacific: 'Indo-Pacífico',
          americas: 'América',
        },
      },
    },
  },
};

const CATEGORY_LABELS_ES: Record<LayerCategory, string> = {
  aviation: 'aviación',
  maritime: 'marítimo',
  cameras: 'cámaras',
  space: 'espacio',
  hazards: 'riesgos',
  infrastructure: 'infraestructura',
  custom: 'personalizada',
};

const HEALTH_LABELS_ES: Record<LayerDescriptor['health']['status'], string> = {
  ok: 'activo',
  demo: 'demo',
  degraded: 'degradado',
  offline: 'sin red',
};

/** Returns localized layer display name, falling back to descriptor name for community plugins. */
export function localizeLayerName(layer: LayerDescriptor, locale: Locale): string {
  if (locale === 'es') {
    return LAYER_TRANSLATIONS_ES[layer.id]?.name ?? layer.name;
  }
  return layer.name;
}

/** Returns localized layer description, falling back to descriptor description. */
export function localizeLayerDescription(layer: LayerDescriptor, locale: Locale): string {
  if (locale === 'es') {
    return LAYER_TRANSLATIONS_ES[layer.id]?.description ?? layer.description;
  }
  return layer.description;
}

/** Returns localized filter label, falling back to the filter definition label. */
export function localizeFilterLabel(
  layerId: string,
  filter: LayerFilterDefinition,
  locale: Locale,
): string {
  if (locale === 'es') {
    return LAYER_TRANSLATIONS_ES[layerId]?.filters?.[filter.id]?.label ?? filter.label;
  }
  return filter.label;
}

/** Returns localized `<select>` option label, falling back to option.label. */
export function localizeFilterOption(
  layerId: string,
  filterId: string,
  option: { value: string; label: string },
  locale: Locale,
): string {
  if (locale === 'es') {
    return (
      LAYER_TRANSLATIONS_ES[layerId]?.filters?.[filterId]?.options?.[option.value] ??
      option.label
    );
  }
  return option.label;
}

/** Returns localized layer category label for badges and inspector headers. */
export function localizeCategory(category: LayerCategory, locale: Locale): string {
  return locale === 'es' ? CATEGORY_LABELS_ES[category] : category;
}

/** Returns localized health badge text while preserving `demo` unambiguously in both locales. */
export function localizeHealthStatus(
  status: LayerDescriptor['health']['status'],
  locale: Locale,
): string {
  return locale === 'es' ? HEALTH_LABELS_ES[status] : status;
}
