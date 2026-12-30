import { create } from 'zustand';
import { MESSAGES, type Locale, type MessageKey } from './messages';

export type { Locale, MessageKey };

export const LOCALE_STORAGE_KEY = 'openargos.locale.v1';

/** Reads persisted UI locale safely, falling back to `'en'` on missing or invalid storage. */
export function loadLocale(): Locale {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    return raw === 'es' ? 'es' : 'en';
  } catch {
    return 'en';
  }
}

function syncDocumentLang(locale: Locale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

export interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
}

const initialLocale = loadLocale();
syncDocumentLang(initialLocale);

/** Lightweight client-side ES/EN UI language store persisted in `localStorage`. */
export const useLocaleStore = create<LocaleState>((set, get) => ({
  locale: initialLocale,
  setLocale: (locale) => {
    syncDocumentLang(locale);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage quota/privacy mode errors cleanly.
    }
    set({ locale });
  },
  toggleLocale: () => {
    const next: Locale = get().locale === 'en' ? 'es' : 'en';
    get().setLocale(next);
  },
}));

/** React hook returning a strongly-typed translator bound to the active UI locale. */
export function useT(): (key: MessageKey) => string {
  const locale = useLocaleStore((s) => s.locale);
  return (key) => MESSAGES[locale][key];
}
