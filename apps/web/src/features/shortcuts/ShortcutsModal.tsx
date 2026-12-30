import { useEffect, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useT, type MessageKey } from '../../i18n/useLocaleStore';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const ROWS: Array<{ keys: string; labelKey: MessageKey }> = [
  { keys: '/', labelKey: 'shortcuts.search' },
  { keys: 'M', labelKey: 'shortcuts.measure' },
  { keys: 'A', labelKey: 'shortcuts.annotations' },
  { keys: 'T', labelKey: 'shortcuts.timeline' },
  { keys: 'W', labelKey: 'shortcuts.workspace' },
  { keys: '1 / 2 / 3', labelKey: 'shortcuts.modes' },
  { keys: '?', labelKey: 'shortcuts.help' },
  { keys: 'Esc', labelKey: 'shortcuts.escape' },
];

/** Accessible modal listing OpenArgos global keyboard shortcuts (lazy-loaded on demand). */
export function ShortcutsModal() {
  const close = () => useWorkbenchStore.getState().setShortcutsHelpOpen(false);
  const t = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey) {
        if (
          document.activeElement === first ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          e.preventDefault();
          last.focus();
        }
      } else if (
        document.activeElement === last ||
        !dialogRef.current.contains(document.activeElement)
      ) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus();
    };
  }, []);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('shortcuts.title')}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-950 p-4 font-mono text-xs text-slate-200 shadow-2xl">
        <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-sky-400" />
            <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-100">
              {t('shortcuts.title')}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label={t('shortcuts.close')}
            onClick={close}
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <dl className="space-y-2">
          {ROWS.map((row) => (
            <div key={row.keys} className="flex items-center justify-between gap-3">
              <dt className="text-slate-300">{t(row.labelKey)}</dt>
              <dd className="shrink-0 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-sky-300">
                {row.keys}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
