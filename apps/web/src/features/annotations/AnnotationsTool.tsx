import { useEffect, useState } from 'react';
import { MapPin, Trash2 } from 'lucide-react';
import {
  MAX_ANNOTATIONS,
  MAX_AREA_NAME,
  MAX_NOTE_TEXT,
  areaCenter,
  areaToPolygons,
  type Annotation,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useAnnotationStore } from './useAnnotationStore';

const NARROW_VIEWPORT_PX = 768;
const TOAST_MS = 6000;
const BUTTON =
  'rounded border border-slate-700 px-2 py-0.5 hover:border-cyan-500 disabled:opacity-40';

function focusTarget(annotation: Annotation) {
  return annotation.kind === 'note'
    ? { ...annotation.point, zoom: 10 }
    : areaCenter(annotation.ring);
}

/** Short-lived notice for the newest geofence alert. */
function AlertToast() {
  const latest = useAnnotationStore((s) => s.alerts[0]);
  const [visibleId, setVisibleId] = useState<string | null>(null);

  useEffect(() => {
    if (!latest) return;
    setVisibleId(latest.id);
    const timer = window.setTimeout(() => setVisibleId(null), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [latest]);

  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-x-3 top-3 z-30 flex justify-center"
    >
      {latest && visibleId === latest.id && (
        <p className="rounded-md border border-cyan-500/60 bg-slate-950/95 px-3 py-1.5 font-mono text-[11px] text-cyan-200">
          {latest.simulated && 'SIMULATED · '}
          {latest.entityLabel} {latest.type === 'enter' ? 'entered' : 'left'}{' '}
          {latest.areaName}
        </p>
      )}
    </div>
  );
}

/** Notes and areas of interest: drawing, list and geofence alert log. */
export function AnnotationsTool() {
  const { annotations, panelOpen, draft, alerts, unread, storageError } =
    useAnnotationStore();
  const { setPanelOpen, startDraft, cancelDraft, saveDraft, remove, clearAlerts } =
    useAnnotationStore.getState();
  const measuring = useMeasureStore((s) => s.active);
  const [text, setText] = useState('');

  // The ruler and this tool both consume map clicks: only one can be open.
  useEffect(() => {
    if (measuring && useAnnotationStore.getState().panelOpen) setPanelOpen(false);
  }, [measuring, setPanelOpen]);

  // Leaving the globe unmounts this tool: an unfinished drawing must not linger.
  useEffect(() => () => cancelDraft(), [cancelDraft]);

  const toggle = () => {
    if (!panelOpen) {
      useMeasureStore.getState().setActive(false);
      const workbench = useWorkbenchStore.getState();
      workbench.selectEntity(null);
      if (window.innerWidth < NARROW_VIEWPORT_PX) workbench.setLayerPanelOpen(false);
    }
    setPanelOpen(!panelOpen);
  };

  const begin = (kind: 'note' | 'area') => {
    setText('');
    startDraft(kind);
  };

  const hasEnoughPoints =
    draft !== null && draft.points.length >= (draft.kind === 'note' ? 1 : 3);
  const enclosesNothing =
    hasEnoughPoints && draft.kind === 'area' && areaToPolygons(draft.points).length === 0;
  const canSave = hasEnoughPoints && !enclosesNothing;
  const isFull = annotations.length >= MAX_ANNOTATIONS;

  return (
    <>
      <AlertToast />
      <button
        type="button"
        aria-label="Annotations and areas"
        aria-pressed={panelOpen}
        title="Annotations and areas"
        onClick={toggle}
        className={`absolute bottom-48 right-2.5 z-30 rounded-md border p-1.5 shadow-lg ${
          panelOpen
            ? 'border-cyan-400 bg-cyan-400/20 text-cyan-300'
            : 'border-slate-700 bg-slate-950/90 text-slate-300 hover:text-white'
        }`}
      >
        <MapPin className="h-4 w-4" />
        {unread > 0 && (
          <span className="absolute -left-2 -top-2 rounded-full bg-cyan-400 px-1 font-mono text-[9px] font-bold text-slate-950">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {panelOpen && (
        <section
          aria-label="Annotations"
          className="absolute bottom-14 right-14 z-30 flex max-h-[60%] w-64 flex-col gap-2 overflow-y-auto rounded-xl border border-slate-700 bg-slate-950/95 p-3 font-mono text-[11px] text-slate-200 shadow-2xl"
        >
          {!draft ? (
            <div className="flex gap-1.5">
              <button
                type="button"
                className={BUTTON}
                disabled={isFull}
                onClick={() => begin('note')}
              >
                Add note
              </button>
              <button
                type="button"
                className={BUTTON}
                disabled={isFull}
                onClick={() => begin('area')}
              >
                Draw area
              </button>
            </div>
          ) : (
            <form
              className="flex flex-col gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (canSave) saveDraft(text);
              }}
            >
              <p className="text-slate-400">
                {draft.kind === 'note'
                  ? 'Click the map to place the note.'
                  : `Click the map to add corners (${draft.points.length}, min 3).`}
              </p>
              <input
                type="text"
                aria-label={draft.kind === 'note' ? 'Note text' : 'Area name'}
                maxLength={draft.kind === 'note' ? MAX_NOTE_TEXT : MAX_AREA_NAME}
                value={text}
                onChange={(e) => setText(e.target.value)}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1"
              />
              <div className="flex gap-1.5">
                <button type="submit" className={BUTTON} disabled={!canSave}>
                  Save
                </button>
                <button type="button" className={BUTTON} onClick={cancelDraft}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {enclosesNothing && (
            <p role="alert" className="text-amber-300">
              These corners enclose no area. Add one away from the line.
            </p>
          )}
          {isFull && (
            <p role="alert" className="text-amber-300">
              Limit of {MAX_ANNOTATIONS} annotations reached. Delete one to add more.
            </p>
          )}
          {storageError && (
            <p role="alert" className="text-amber-300">
              Could not save in this browser: changes will be lost on reload.
            </p>
          )}
          {annotations.length === 0 ? (
            <p className="text-slate-500">
              Nothing yet. Notes and areas stay in this browser.
            </p>
          ) : (
            <ul>
              {annotations.map((a) => {
                const title = a.kind === 'note' ? a.text : a.name;
                return (
                  <li key={a.id} className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      className="truncate text-left hover:text-cyan-300"
                      onClick={() =>
                        useWorkbenchStore.getState().requestFlyTo(focusTarget(a))
                      }
                    >
                      {a.kind === 'area' ? '▱' : '●'} {title}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${title}`}
                      onClick={() => remove(a.id)}
                      className="text-slate-500 hover:text-rose-300"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {alerts.length > 0 && (
            <div className="border-t border-slate-800 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Area alerts</span>
                <button type="button" className={BUTTON} onClick={clearAlerts}>
                  Clear
                </button>
              </div>
              <ol aria-label="Area alerts" className="mt-1">
                {alerts.map((alert) => (
                  <li key={alert.id} className="text-slate-300">
                    {alert.at.slice(11, 19)}Z {alert.type === 'enter' ? '→' : '←'}{' '}
                    {alert.entityLabel} · {alert.areaName}
                    {alert.simulated && ' (SIMULATED)'}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>
      )}
    </>
  );
}
