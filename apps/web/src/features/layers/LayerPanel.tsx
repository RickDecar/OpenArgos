import { memo } from 'react';
import {
  AlertTriangle,
  Building2,
  Cable,
  Camera,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Compass,
  Filter,
  Globe,
  Layers,
  Mountain,
  Plane,
  RotateCcw,
  Satellite,
  Ship,
} from 'lucide-react';
import {
  MAX_FILTER_TEXT,
  type LayerCategory,
  type LayerDescriptor,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useTimelineStore } from '../timeline/useTimelineStore';
import { resolveVisibleLayerFeatures } from '../timeline/timelineProjector';
import { useLocaleStore, useT } from '../../i18n/useLocaleStore';
import {
  localizeFilterLabel,
  localizeFilterOption,
  localizeHealthStatus,
  localizeLayerName,
} from '../../i18n/layerI18n';

const PRESET_VIEWS = [
  { label: 'Europe', lon: 4.5, lat: 46.2, zoom: 4.3, pitch: 24, bearing: 0 },
  { label: 'Madrid 3D', lon: -3.7038, lat: 40.4169, zoom: 15.6, pitch: 60, bearing: -25 },
  { label: 'Gibraltar', lon: -5.45, lat: 36.05, zoom: 9.6, pitch: 42, bearing: 10 },
  { label: 'London 3D', lon: -0.1219, lat: 51.5008, zoom: 15.4, pitch: 58, bearing: 20 },
  { label: 'NYC 3D', lon: -74.012, lat: 40.708, zoom: 15.5, pitch: 62, bearing: -15 },
];

function CategoryIcon({ category, color }: { category: LayerCategory; color: string }) {
  const props = { className: 'h-4 w-4 shrink-0', style: { color } };
  switch (category) {
    case 'aviation':
      return <Plane {...props} />;
    case 'maritime':
      return <Ship {...props} />;
    case 'cameras':
      return <Camera {...props} />;
    case 'space':
      return <Satellite {...props} />;
    case 'hazards':
      return <AlertTriangle {...props} />;
    case 'infrastructure':
      return <Cable {...props} />;
    default:
      return <Layers {...props} />;
  }
}

function HealthBadge({
  status,
  message,
  label,
}: {
  status: LayerDescriptor['health']['status'];
  message?: string;
  label: string;
}) {
  const styles: Record<LayerDescriptor['health']['status'], string> = {
    ok: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    demo: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    degraded: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    offline: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  };
  return (
    <span
      title={message ?? status}
      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${styles[status]}`}
    >
      {label}
    </span>
  );
}

/**
 * Isolated layer card subscribed only to its own `layer.id` telemetry slice
 * to prevent unrelated layer ticks from re-rendering sibling rows.
 */
const LayerRow = memo(function LayerRow({ layer }: { layer: LayerDescriptor }) {
  const enabled = useWorkbenchStore((s) => s.enabledLayers[layer.id] !== false);
  const filters = useWorkbenchStore((s) => s.layerFilters[layer.id]);
  const collection = useWorkbenchStore((s) => s.layerData[layer.id]);
  const toggleLayer = useWorkbenchStore((s) => s.toggleLayer);
  const setLayerFilter = useWorkbenchStore((s) => s.setLayerFilter);
  const resetLayerFilters = useWorkbenchStore((s) => s.resetLayerFilters);
  const tlOpen = useTimelineStore((s) => s.open);
  const tlMode = useTimelineStore((s) => s.mode);
  const tlWindow = useTimelineStore((s) => s.window);
  const tlCursorMs = useTimelineStore((s) => s.cursorMs);
  const locale = useLocaleStore((s) => s.locale);
  const t = useT();
  const displayName = localizeLayerName(layer, locale);
  const statusLabel = localizeHealthStatus(layer.health.status, locale);

  const rawFeatures = collection?.features ?? [];
  const visibleCount = resolveVisibleLayerFeatures(layer, rawFeatures, filters, {
    open: tlOpen,
    mode: tlMode,
    window: tlWindow,
    cursorMs: tlCursorMs,
  }).length;
  const hasActiveFilters = Boolean(
    filters &&
    Object.values(filters).some((v) => v !== '' && v !== 'all' && v !== 0 && v !== false),
  );

  return (
    <div
      className={`rounded-lg border transition ${
        enabled
          ? 'border-slate-700/90 bg-slate-900/80'
          : 'border-slate-800/70 bg-slate-950/60 opacity-75'
      }`}
    >
      <div className="flex items-start justify-between gap-2 p-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <div className="mt-0.5 shrink-0">
            <CategoryIcon category={layer.category} color={layer.styleHint.color} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-slate-100">
                {displayName}
              </span>
              <HealthBadge
                status={layer.health.status}
                message={layer.health.message}
                label={statusLabel}
              />
            </div>
            <p className="mt-0.5 font-mono text-[10px] text-slate-400">
              {visibleCount} / {Math.max(rawFeatures.length, visibleCount)}{' '}
              {t('layers.tracked')}
            </p>
            {layer.health.message && (
              <p
                className="mt-0.5 truncate text-[10px] text-slate-500"
                title={layer.health.message}
              >
                {layer.health.message}
              </p>
            )}
            {enabled && (
              <p
                className="mt-0.5 truncate font-mono text-[9px] text-slate-500"
                title={`${layer.attribution.name} (${layer.attribution.license})`}
              >
                {layer.attribution.name}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={
            locale === 'es'
              ? `Alternar capa ${displayName}`
              : `Toggle ${displayName} layer`
          }
          onClick={() => toggleLayer(layer.id)}
          className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
            enabled ? 'bg-sky-500' : 'bg-slate-700'
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
              enabled ? 'translate-x-4.5' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* Declarative Filter Controls */}
      {enabled && layer.filters.length > 0 && (
        <div className="space-y-2 border-t border-slate-800/80 px-2.5 py-2">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">
              <Filter className="h-3 w-3" /> {t('layers.filters')}
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                aria-label={
                  locale === 'es'
                    ? `Restablecer filtros de ${displayName}`
                    : `Reset filters for ${displayName}`
                }
                onClick={() => resetLayerFilters(layer.id)}
                className="flex items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300"
              >
                <RotateCcw className="h-2.5 w-2.5" /> {t('layers.reset')}
              </button>
            )}
          </div>

          {layer.filters.map((f) => {
            const val = filters?.[f.id];
            const filterLabel = localizeFilterLabel(layer.id, f, locale);
            if (f.type === 'search') {
              return (
                <input
                  key={f.id}
                  type="text"
                  maxLength={MAX_FILTER_TEXT}
                  aria-label={filterLabel}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setLayerFilter(layer.id, f.id, e.target.value)}
                  placeholder={
                    locale === 'es'
                      ? `Filtrar ${filterLabel}...`
                      : `Filter ${filterLabel}...`
                  }
                  className="w-full rounded border border-slate-700/80 bg-slate-950/90 px-2 py-1 font-mono text-[11px] text-slate-200 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              );
            }

            if (f.type === 'select' && f.options) {
              return (
                <div key={f.id} className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={`${layer.id}-${f.id}`}
                    className="text-[11px] text-slate-400"
                  >
                    {filterLabel}
                  </label>
                  <select
                    id={`${layer.id}-${f.id}`}
                    value={typeof val === 'string' ? val : 'all'}
                    onChange={(e) => setLayerFilter(layer.id, f.id, e.target.value)}
                    className="rounded border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
                  >
                    {f.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {localizeFilterOption(layer.id, f.id, opt, locale)}
                      </option>
                    ))}
                  </select>
                </div>
              );
            }

            if (f.type === 'range') {
              const numVal = typeof val === 'number' ? val : (f.min ?? 0);
              return (
                <div key={f.id} className="space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-slate-400">
                    <label htmlFor={`${layer.id}-${f.id}`}>{filterLabel}</label>
                    <span className="text-sky-300">
                      {numVal} {f.unit ?? ''}
                    </span>
                  </div>
                  <input
                    id={`${layer.id}-${f.id}`}
                    type="range"
                    min={f.min ?? 0}
                    max={f.max ?? 100}
                    step={f.step ?? 1}
                    value={numVal}
                    onChange={(e) =>
                      setLayerFilter(layer.id, f.id, Number(e.target.value))
                    }
                    className="h-1.5 w-full cursor-pointer accent-sky-400"
                  />
                </div>
              );
            }

            if (f.type === 'boolean') {
              const checked = Boolean(val);
              return (
                <label
                  key={f.id}
                  className="flex cursor-pointer items-center justify-between text-[11px] text-slate-300"
                >
                  <span>{filterLabel}</span>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setLayerFilter(layer.id, f.id, e.target.checked)}
                    className="accent-sky-400"
                  />
                </label>
              );
            }

            return null;
          })}
        </div>
      )}
    </div>
  );
});

/** Collapsible sidebar listing all dynamic OSINT layers, display toggles, and 3D waypoints. */
export function LayerPanel() {
  const open = useWorkbenchStore((s) => s.layerPanelOpen);
  const setOpen = useWorkbenchStore((s) => s.setLayerPanelOpen);
  const layers = useWorkbenchStore((s) => s.layers);
  const projection = useWorkbenchStore((s) => s.projection);
  const setProjection = useWorkbenchStore((s) => s.setProjection);
  const buildings3dEnabled = useWorkbenchStore((s) => s.buildings3dEnabled);
  const setBuildings3dEnabled = useWorkbenchStore((s) => s.setBuildings3dEnabled);
  const terrain3dEnabled = useWorkbenchStore((s) => s.terrain3dEnabled);
  const setTerrain3dEnabled = useWorkbenchStore((s) => s.setTerrain3dEnabled);
  const clusteringEnabled = useWorkbenchStore((s) => s.clusteringEnabled);
  const setClusteringEnabled = useWorkbenchStore((s) => s.setClusteringEnabled);
  const requestFlyTo = useWorkbenchStore((s) => s.requestFlyTo);
  const t = useT();

  if (!open) {
    return (
      <button
        type="button"
        aria-label={t('layers.expand')}
        onClick={() => setOpen(true)}
        className="pointer-events-auto flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950/85 px-3 py-2 text-xs font-medium text-slate-200 shadow-xl backdrop-blur-md transition hover:border-sky-500/50 hover:text-white"
      >
        <Layers className="h-4 w-4 text-sky-400" />
        <span>
          {t('layers.button')} ({layers.length})
        </span>
        <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
      </button>
    );
  }

  return (
    <aside
      aria-label="OSINT Layers Panel"
      className="pointer-events-auto flex max-h-[calc(100vh-14.5rem)] md:max-h-[calc(100vh-11rem)] w-80 flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/88 shadow-2xl backdrop-blur-md"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-sky-400" />
          <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-slate-200">
            {t('layers.title')}
          </h2>
        </div>
        <button
          type="button"
          aria-label={t('layers.collapse')}
          onClick={() => setOpen(false)}
          title="Collapse panel"
          className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* Globe Display Controls */}
      <div className="grid grid-cols-2 gap-1.5 border-b border-slate-800/80 px-3.5 py-2.5">
        <button
          type="button"
          aria-pressed={projection === 'globe'}
          onClick={() => setProjection(projection === 'globe' ? 'mercator' : 'globe')}
          className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 font-mono text-[11px] transition ${
            projection === 'globe'
              ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Globe className="h-3.5 w-3.5" />
          {projection === 'globe' ? t('layers.globe3d') : t('layers.flat2d')}
        </button>
        <button
          type="button"
          aria-pressed={buildings3dEnabled}
          onClick={() => setBuildings3dEnabled(!buildings3dEnabled)}
          className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 font-mono text-[11px] transition ${
            buildings3dEnabled
              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Building2 className="h-3.5 w-3.5" />
          {t('layers.buildings3d')}
        </button>
        <button
          type="button"
          aria-pressed={terrain3dEnabled}
          onClick={() => setTerrain3dEnabled(!terrain3dEnabled)}
          className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 font-mono text-[11px] transition ${
            terrain3dEnabled
              ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Mountain className="h-3.5 w-3.5" />
          {t('layers.terrain3d')}
        </button>
        <button
          type="button"
          aria-pressed={clusteringEnabled}
          onClick={() => setClusteringEnabled(!clusteringEnabled)}
          className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 font-mono text-[11px] transition ${
            clusteringEnabled
              ? 'border-violet-500/50 bg-violet-500/15 text-violet-300'
              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
          }`}
        >
          <CircleDot className="h-3.5 w-3.5" />
          {t('layers.clusters')}
        </button>
      </div>

      {/* Scrollable Layer List */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {layers.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4 text-center text-xs text-slate-400">
            {t('layers.connecting')}
          </div>
        ) : (
          layers.map((layer) => <LayerRow key={layer.id} layer={layer} />)
        )}
      </div>

      {/* Quick Tactical Waypoints */}
      <div className="border-t border-slate-800/80 p-3">
        <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-slate-400">
          <Compass className="h-3 w-3 text-sky-400" />
          {t('layers.waypoints')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PRESET_VIEWS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => requestFlyTo(preset)}
              className="rounded border border-slate-800 bg-slate-900/90 px-2 py-1 font-mono text-[10px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-300"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}
