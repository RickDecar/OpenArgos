import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Search, X } from 'lucide-react';
import {
  geocodeResponseSchema,
  parseCoordinates,
  type GeocodeResponse,
  type GeocodeResult,
} from '@openargos/shared';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useT } from '../../i18n/useLocaleStore';
import { resolveApiBaseUrl } from '../../services/apiConfig';

const REQUEST_TIMEOUT_MS = 12_000;
const COORDINATE_ZOOM = 14;
const PLACE_ZOOM = 12;

/**
 * Header control that flies the camera to typed coordinates (parsed offline) or to a
 * place resolved by the BFF geocoder. Searches only on submit, never per keystroke.
 */
export function SearchBox() {
  const open = useWorkbenchStore((s) => s.searchOpen);
  const setOpen = useWorkbenchStore((s) => s.setSearchOpen);
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<GeocodeResponse | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const t = useT();

  useEffect(() => {
    if (!open) {
      requestRef.current?.abort();
      setBusy(false);
    }
  }, [open]);

  useEffect(
    () => () => {
      requestRef.current?.abort();
      useWorkbenchStore.getState().setSearchOpen(false);
    },
    [],
  );

  const close = () => {
    requestRef.current?.abort();
    setOpen(false);
    setBusy(false);
  };

  const flyTo = (lat: number, lon: number, zoom: number) => {
    useWorkbenchStore.getState().requestFlyTo({ lat, lon, zoom });
    close();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    requestRef.current?.abort();
    setResponse(null);
    setMessage(null);
    setBusy(false);

    const coords = parseCoordinates(query);
    if (coords) {
      if (coords.ok) flyTo(coords.lat, coords.lon, COORDINATE_ZOOM);
      else setMessage(t('search.outOfRange'));
      return;
    }
    if (query.trim().length < 2) {
      setMessage(t('search.tooShort'));
      return;
    }

    const controller = new AbortController();
    requestRef.current = controller;
    const timer = window.setTimeout(
      () => controller.abort('timeout'),
      REQUEST_TIMEOUT_MS,
    );
    setBusy(true);
    try {
      const res = await fetch(
        `${resolveApiBaseUrl()}/api/geocode?q=${encodeURIComponent(query.trim())}`,
        { signal: controller.signal },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = geocodeResponseSchema.parse(await res.json());
      if (requestRef.current !== controller) return;
      setResponse(data);
      if (data.results.length === 0) setMessage(t('search.noMatches'));
    } catch (err) {
      // A superseded request must not overwrite the state of the newer one.
      if (requestRef.current !== controller) return;
      if (controller.signal.aborted && controller.signal.reason !== 'timeout') return;
      console.warn('[OpenArgos] Place search failed', err);
      setMessage(t('search.unavailable'));
    } finally {
      window.clearTimeout(timer);
      if (requestRef.current === controller) setBusy(false);
    }
  };

  const choose = (result: GeocodeResult) => flyTo(result.lat, result.lon, PLACE_ZOOM);

  return (
    <>
      <button
        type="button"
        aria-label={t('header.searchAria')}
        aria-expanded={open}
        title={`${t('header.searchAria')} (/)`}
        onClick={() => (open ? close() : setOpen(true))}
        className="flex items-center gap-1 rounded border border-slate-800 bg-slate-900/80 px-1.5 py-1 text-[10px] text-slate-300 transition hover:border-sky-500/50 hover:text-white sm:px-2"
      >
        <Search className="h-3 w-3 text-sky-400" />
        <span className="hidden xl:inline">{t('header.search')}</span>
      </button>
      {open &&
        // Portal: the header clips overflow and would hide the dropdown.
        createPortal(
          <div
            role="dialog"
            aria-label={t('search.dialogAria')}
            className="fixed left-1/2 top-14 z-50 w-[min(24rem,calc(100vw-1rem))] -translate-x-1/2 rounded-xl border border-slate-700 bg-slate-950/95 p-2.5 font-mono text-xs text-slate-200 shadow-2xl"
          >
            <form onSubmit={(e) => void submit(e)} className="flex gap-1.5">
              <input
                autoFocus
                aria-label={t('search.inputAria')}
                placeholder="Madrid  ·  40.4168, -3.7038"
                maxLength={120}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 outline-none focus:border-sky-500"
              />
              <button
                type="submit"
                disabled={busy}
                className="rounded border border-sky-500/50 bg-sky-500/15 px-2 text-sky-300 disabled:opacity-50"
              >
                {busy ? '…' : t('search.submit')}
              </button>
              <button type="button" aria-label={t('search.closeAria')} onClick={close}>
                <X className="h-3.5 w-3.5 text-slate-400" />
              </button>
            </form>
            {message && (
              <p role="status" className="mt-2 text-amber-300">
                {message}
              </p>
            )}
            {response && response.results.length > 0 && (
              <ul className="mt-2 max-h-60 overflow-y-auto">
                {response.results.map((r, i) => (
                  <li key={`${r.lat},${r.lon},${i}`}>
                    <button
                      type="button"
                      onClick={() => choose(r)}
                      className="w-full rounded px-2 py-1 text-left hover:bg-slate-800"
                    >
                      {r.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {response && (
              <p className="mt-1.5 text-[10px] text-slate-500">
                {response.source === 'demo' ? '[DEMO] ' : ''}
                {response.attribution}
              </p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
