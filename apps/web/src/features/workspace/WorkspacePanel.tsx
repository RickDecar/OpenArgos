import { useRef, useState } from 'react';
import {
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_SAVED_SESSIONS,
  MAX_SESSION_NAME,
  type ImportedLayer,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useT } from '../../i18n/useLocaleStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { useTimelineStore } from '../timeline/useTimelineStore';
import { parseLocalAnalystFile } from './parseLocalLayers';
import {
  downloadInvestigationBundle,
  looksLikeInvestigationBundle,
  parseInvestigationBundle,
} from './exportBundle';
import { useWorkspaceStore } from './useWorkspaceStore';

const NARROW_VIEWPORT_PX = 768;

function flyToLayerBounds(layer: ImportedLayer): void {
  if (!layer.bounds) return;
  const [west, south, east, north] = layer.bounds;
  const lon = (west + east) / 2;
  const lat = (south + north) / 2;
  const span = Math.max(Math.abs(east - west), Math.abs(north - south));
  const zoom =
    span <= 0.01 ? 13 : span <= 0.1 ? 10.5 : span <= 1 ? 8 : span <= 10 ? 5.5 : 3.5;
  useWorkbenchStore.getState().requestFlyTo({ lon, lat, zoom, pitch: 20 });
}

/**
 * Local analyst workspace panel:
 * - 100% browser-side GeoJSON / KML / GPX layer import (zero server uploads)
 * - Named localStorage sessions with replace/merge confirmation (never silent overwrite)
 * - Portable OpenArgos Investigation Bundle (.json) export & atomic re-import
 */
export function WorkspacePanel() {
  const open = useWorkspaceStore((s) => s.open);
  const importedLayers = useWorkspaceStore((s) => s.importedLayers);
  const sessions = useWorkspaceStore((s) => s.sessions);
  const corruptSessionCount = useWorkspaceStore((s) => s.corruptSessionCount);
  const storageError = useWorkspaceStore((s) => s.storageError);
  const pendingRestore = useWorkspaceStore((s) => s.pendingRestore);
  const {
    setOpen,
    addImportedLayer,
    toggleImportedLayer,
    removeImportedLayer,
    saveSession,
    requestRestoreSession,
    requestRestoreBundle,
    confirmPendingRestore,
    cancelPendingRestore,
    deleteSession,
    clearCorruptSessions,
  } = useWorkspaceStore.getState();

  const [sessionName, setSessionName] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const t = useT();

  const togglePanel = () => {
    if (!open) {
      useMeasureStore.getState().setActive(false);
      useAnnotationStore.getState().setPanelOpen(false);
      useTimelineStore.getState().setOpen(false);
      if (window.innerWidth < NARROW_VIEWPORT_PX) {
        useWorkbenchStore.getState().setLayerPanelOpen(false);
      }
    }
    setOpen(!open);
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const rawText = await file.text();
      if (looksLikeInvestigationBundle(rawText)) {
        const parsed = parseInvestigationBundle(rawText);
        if (!parsed.ok) {
          setErrorMsg(parsed.error);
          return;
        }
        const res = requestRestoreBundle(parsed.bundle);
        if (res.status === 'error') {
          setErrorMsg(res.error);
        } else if (res.status === 'applied') {
          setStatusMsg(t('workspace.bundleLoaded'));
        }
        return;
      }

      const parsed = parseLocalAnalystFile(rawText, file.name);
      if (!parsed.ok) {
        setErrorMsg(parsed.error);
        return;
      }
      const added = addImportedLayer(parsed.layer);
      if (!added.ok) {
        setErrorMsg(added.error);
        return;
      }
      flyToLayerBounds(parsed.layer);
      setStatusMsg(
        `${t('workspace.importedOk')} ${parsed.layer.name} (${parsed.layer.featureCount})`,
      );
    } catch {
      setErrorMsg(t('workspace.readFailed'));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const sessionsAtLimit = sessions.length >= MAX_SAVED_SESSIONS;

  const handleSaveSession = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    const trimmed = sessionName.trim();
    if (!trimmed) return;
    const res = saveSession(trimmed);
    if (!res.ok) {
      if (res.reason === 'limit_reached') {
        setErrorMsg(t('workspace.sessionLimitReached'));
      } else if (res.reason === 'storage_error') {
        setErrorMsg(t('workspace.storageError'));
      } else {
        setErrorMsg(t('workspace.sessionSaveError'));
      }
      return;
    }
    setSessionName('');
    setStatusMsg(
      res.omittedImportedLayers
        ? t('workspace.sessionSavedOmitted')
        : t('workspace.sessionSaved'),
    );
  };

  const handleLoadSession = (id: string) => {
    setErrorMsg(null);
    setStatusMsg(null);
    const res = requestRestoreSession(id);
    if (res.status === 'error') setErrorMsg(res.error);
    else if (res.status === 'applied') setStatusMsg(t('workspace.sessionRestored'));
  };

  const handleConfirmRestore = (strategy: 'replace' | 'merge') => {
    const { droppedLayers, keptExistingRuler } = confirmPendingRestore(strategy);
    setErrorMsg(null);
    const notes: string[] = [];
    if (droppedLayers > 0) {
      notes.push(`${droppedLayers} ${t('workspace.layersSkipped')}`);
    }
    if (keptExistingRuler) {
      notes.push(t('workspace.rulerKeptNotice'));
    }
    setStatusMsg(
      notes.length > 0
        ? `${t('workspace.sessionRestored')} (${notes.join('; ')})`
        : t('workspace.sessionRestored'),
    );
  };

  const handleExportBundle = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { filename } = await downloadInvestigationBundle(
        sessionName.trim() || undefined,
      );
      setStatusMsg(`${t('workspace.bundleExported')} ${filename}`);
    } catch {
      setErrorMsg(t('workspace.bundleExportFailed'));
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label={t('workspace.button')}
        aria-pressed={open}
        title={`${t('workspace.button')} (W)`}
        onClick={togglePanel}
        className={`absolute bottom-72 right-2.5 z-30 rounded-md border p-1.5 shadow-lg ${
          open || importedLayers.length > 0
            ? 'border-fuchsia-400 bg-fuchsia-500/20 text-fuchsia-200'
            : 'border-slate-700 bg-slate-950/90 text-slate-300 hover:text-white'
        }`}
      >
        <FolderKanban className="h-4 w-4" />
        {importedLayers.length > 0 && (
          <span className="absolute -left-2 -top-2 rounded-full bg-fuchsia-400 px-1 font-mono text-[9px] font-bold text-slate-950">
            {importedLayers.length}
          </span>
        )}
      </button>

      {open && (
        <section
          aria-label={t('workspace.section')}
          className="pointer-events-auto absolute left-3 right-14 top-14 z-30 flex max-h-[calc(100vh-8rem)] flex-col gap-2.5 overflow-y-auto rounded-xl border border-slate-700 bg-slate-950/95 p-3 font-mono text-[11px] text-slate-200 shadow-2xl backdrop-blur-md md:bottom-14 md:left-auto md:right-14 md:top-auto md:max-h-[70vh] md:w-96"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <div className="flex items-center gap-1.5">
              <FolderKanban className="h-3.5 w-3.5 text-fuchsia-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                {t('workspace.title')}
              </h2>
            </div>
            <button
              type="button"
              aria-label={t('workspace.close')}
              onClick={() => setOpen(false)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 100% Local Privacy Notice */}
          <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-200">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>{t('workspace.localOnlyNotice')}</span>
          </div>

          {/* Pending Restore Confirmation (D3: never silently overwrite active work) */}
          {pendingRestore && (
            <div
              role="alertdialog"
              aria-label={t('workspace.confirmTitle')}
              data-testid="workspace-restore-confirm"
              className="space-y-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 p-2.5 text-[10px] text-amber-100"
            >
              <p className="font-semibold">
                {t('workspace.confirmPrompt')} “{pendingRestore.label}”
              </p>
              <p className="text-amber-200/90">{t('workspace.confirmDetail')}</p>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleConfirmRestore('merge')}
                  className="rounded border border-sky-400/70 bg-sky-500/20 px-2 py-0.5 text-sky-100 hover:bg-sky-500/30"
                >
                  {t('workspace.merge')}
                </button>
                <button
                  type="button"
                  onClick={() => handleConfirmRestore('replace')}
                  className="rounded border border-amber-400/70 bg-amber-500/25 px-2 py-0.5 text-amber-100 hover:bg-amber-500/35"
                >
                  {t('workspace.replace')}
                </button>
                <button
                  type="button"
                  onClick={cancelPendingRestore}
                  className="rounded border border-slate-600 bg-slate-900 px-2 py-0.5 text-slate-300 hover:text-white"
                >
                  {t('annotations.cancel')}
                </button>
              </div>
            </div>
          )}

          {/* Feedback / Errors */}
          {errorMsg && (
            <p
              role="alert"
              data-testid="workspace-error"
              className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[10px] text-rose-200"
            >
              {errorMsg}
            </p>
          )}
          {statusMsg && (
            <p
              role="status"
              data-testid="workspace-status"
              className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10px] text-sky-200"
            >
              {statusMsg}
            </p>
          )}
          {storageError && !errorMsg && (
            <p role="alert" className="text-[10px] text-amber-300">
              {t('workspace.storageError')}
            </p>
          )}
          {corruptSessionCount > 0 && (
            <div
              role="status"
              data-testid="workspace-corrupt-notice"
              className="flex items-center justify-between gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200"
            >
              <span>
                {corruptSessionCount} {t('workspace.corruptSessionsNotice')}
              </span>
              <button
                type="button"
                onClick={clearCorruptSessions}
                className="shrink-0 rounded border border-amber-500/50 px-1.5 py-0.5 text-[9px] hover:bg-amber-500/20"
              >
                {t('annotations.clear')}
              </button>
            </div>
          )}

          {/* Import File + Export Bundle */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
              <span>{t('workspace.importHeading')}</span>
              <span>GeoJSON · KML · GPX · JSON</span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              data-testid="workspace-file-input"
              aria-label={t('workspace.fileInputAria')}
              accept=".geojson,.json,.kml,.gpx,application/geo+json,application/json,application/vnd.google-earth.kml+xml,application/gpx+xml"
              onChange={(e) => void handleFileSelected(e.target.files?.[0])}
              className="hidden"
            />
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded border border-fuchsia-500/50 bg-fuchsia-500/15 px-2 py-1.5 text-[10px] font-semibold text-fuchsia-200 hover:bg-fuchsia-500/25"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t('workspace.importButton')}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportBundle()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded border border-sky-500/50 bg-sky-500/15 px-2 py-1.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/25"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t('workspace.exportBundle')}</span>
              </button>
            </div>
          </div>

          {/* Imported Layers List */}
          <div className="space-y-1.5 border-t border-slate-800/80 pt-2">
            <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
              <span>{t('workspace.importedLayers')}</span>
              <span>{importedLayers.length}/10</span>
            </div>
            {importedLayers.length === 0 ? (
              <p className="text-[10px] text-slate-500">{t('workspace.noImports')}</p>
            ) : (
              <ul className="space-y-1" data-testid="workspace-imported-list">
                {importedLayers.map((layer) => (
                  <li
                    key={layer.id}
                    className="flex items-center justify-between gap-1.5 rounded border border-slate-800 bg-slate-900/70 px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full border"
                          style={{
                            borderColor: layer.color,
                            backgroundColor: '#020617',
                          }}
                        />
                        <span className="truncate font-semibold text-slate-100">
                          {layer.name}
                        </span>
                        <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 text-[9px] uppercase text-fuchsia-300">
                          {layer.format}
                        </span>
                        {layer.containsDemoData && (
                          <span className="shrink-0 rounded border border-amber-500/50 bg-amber-500/15 px-1 py-0.5 text-[9px] uppercase text-amber-200">
                            DEMO
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[9px] text-slate-400">
                        {t('workspace.localBadge')} · {layer.featureCount}{' '}
                        {t('workspace.features')}
                        {layer.droppedCount > 0 &&
                          ` · ${layer.droppedCount} ${t('workspace.dropped')}`}
                        {layer.truncated && ` · ${t('workspace.truncated')}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {layer.bounds && (
                        <button
                          type="button"
                          aria-label={`${t('workspace.zoomLayer')} ${layer.name}`}
                          onClick={() => flyToLayerBounds(layer)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                        >
                          <Crosshair className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`${t('workspace.toggleLayer')} ${layer.name}`}
                        aria-pressed={layer.visible}
                        onClick={() => toggleImportedLayer(layer.id)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                      >
                        {layer.visible ? (
                          <Eye className="h-3 w-3 text-fuchsia-300" />
                        ) : (
                          <EyeOff className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`${t('workspace.removeLayer')} ${layer.name}`}
                        onClick={() => removeImportedLayer(layer.id)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Saved Sessions */}
          <div className="space-y-1.5 border-t border-slate-800/80 pt-2">
            <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
              <span>{t('workspace.savedSessions')}</span>
              <span>{sessions.length}/20</span>
            </div>
            <form onSubmit={handleSaveSession} className="flex gap-1.5">
              <input
                type="text"
                aria-label={t('workspace.sessionNameAria')}
                placeholder={t('workspace.sessionPlaceholder')}
                maxLength={MAX_SESSION_NAME}
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value)}
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="submit"
                disabled={!sessionName.trim() || sessionsAtLimit}
                className="flex shrink-0 items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
              >
                <Save className="h-3 w-3" />
                <span>{t('annotations.save')}</span>
              </button>
            </form>
            {sessionsAtLimit && (
              <p role="alert" className="text-[10px] text-amber-300">
                {t('workspace.sessionLimitReached')}
              </p>
            )}
            {sessions.length === 0 ? (
              <p className="text-[10px] text-slate-500">{t('workspace.noSessions')}</p>
            ) : (
              <ul className="space-y-1" data-testid="workspace-sessions-list">
                {sessions.map((session) => (
                  <li
                    key={session.id}
                    className="flex items-center justify-between gap-1.5 rounded border border-slate-800 bg-slate-900/70 px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate font-semibold text-slate-100">
                          {session.name}
                        </span>
                        {session.containsDemoData && (
                          <span className="shrink-0 rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[9px] text-amber-300">
                            DEMO
                          </span>
                        )}
                      </div>
                      <p className="text-[9px] text-slate-400">
                        {session.savedAt.slice(0, 16).replace('T', ' ')}Z ·{' '}
                        {session.importedLayers.length} {t('workspace.layersShort')} ·{' '}
                        {session.workspace.annotations.length} {t('workspace.notesShort')}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleLoadSession(session.id)}
                        className="rounded border border-sky-500/50 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-200 hover:bg-sky-500/25"
                      >
                        {t('workspace.load')}
                      </button>
                      <button
                        type="button"
                        aria-label={`${t('workspace.deleteSession')} ${session.name}`}
                        onClick={() => deleteSession(session.id)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </>
  );
}
