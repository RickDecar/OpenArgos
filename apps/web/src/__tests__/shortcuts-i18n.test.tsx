import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { useMeasureStore } from '../features/measure/useMeasureStore';
import { useAnnotationStore } from '../features/annotations/useAnnotationStore';
import { LOCALE_STORAGE_KEY, loadLocale, useLocaleStore } from '../i18n/useLocaleStore';
import { useKeyboardShortcuts } from '../features/shortcuts/useKeyboardShortcuts';
import { ShortcutsModal } from '../features/shortcuts/ShortcutsModal';
import { SearchBox } from '../features/search/SearchBox';
import { ChronolocationPanel } from '../features/chronolocation/ChronolocationPanel';

function ShortcutsHarness() {
  useKeyboardShortcuts();
  const helpOpen = useWorkbenchStore((s) => s.shortcutsHelpOpen);
  return (
    <div>
      <input aria-label="Text field" />
      <SearchBox />
      {helpOpen && <ShortcutsModal />}
    </div>
  );
}

beforeEach(() => {
  localStorage.clear();
  useLocaleStore.getState().setLocale('en');
  useWorkbenchStore.setState({
    activeMode: 'globe',
    selectedRef: null,
    searchOpen: false,
    shortcutsHelpOpen: false,
    cameraModalEntity: null,
    layerPanelOpen: true,
    terrain3dEnabled: false,
  });
  useMeasureStore.getState().setActive(false);
  useAnnotationStore.setState({ panelOpen: false, draft: null });
});

afterEach(() => {
  useLocaleStore.getState().setLocale('en');
  localStorage.clear();
});

describe('keyboard shortcuts & help modal', () => {
  it('handles /, m, a, 1/2/3, ? and prioritized Escape without interfering with text inputs', () => {
    render(<ShortcutsHarness />);

    // Typing inside an input must NOT fire shortcuts
    const input = screen.getByLabelText('Text field');
    fireEvent.keyDown(input, { key: 'm' });
    fireEvent.keyDown(input, { key: '2' });
    fireEvent.keyDown(input, { key: '/' });
    expect(useMeasureStore.getState().active).toBe(false);
    expect(useWorkbenchStore.getState().activeMode).toBe('globe');
    expect(useWorkbenchStore.getState().searchOpen).toBe(false);

    // Modifier combos (Ctrl+M) must be ignored
    fireEvent.keyDown(window, { key: 'm', ctrlKey: true });
    expect(useMeasureStore.getState().active).toBe(false);

    // '/' opens search; Escape closes search
    fireEvent.keyDown(window, { key: '/' });
    expect(useWorkbenchStore.getState().searchOpen).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useWorkbenchStore.getState().searchOpen).toBe(false);

    // 'm' toggles ruler, 'a' switches to annotations panel and closes ruler
    fireEvent.keyDown(window, { key: 'm' });
    expect(useMeasureStore.getState().active).toBe(true);
    fireEvent.keyDown(window, { key: 'a' });
    expect(useMeasureStore.getState().active).toBe(false);
    expect(useAnnotationStore.getState().panelOpen).toBe(true);

    // Escape closes active draft first, then panel
    useAnnotationStore.getState().startDraft('note');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useAnnotationStore.getState().draft).toBeNull();
    expect(useAnnotationStore.getState().panelOpen).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useAnnotationStore.getState().panelOpen).toBe(false);

    // Mode switching via 1 / 2 / 3
    fireEvent.keyDown(window, { key: '2' });
    expect(useWorkbenchStore.getState().activeMode).toBe('chronolocation');
    fireEvent.keyDown(window, { key: '3' });
    expect(useWorkbenchStore.getState().activeMode).toBe('wayback');
    fireEvent.keyDown(window, { key: '1' });
    expect(useWorkbenchStore.getState().activeMode).toBe('globe');

    // '?' opens ShortcutsModal; Escape closes it
    fireEvent.keyDown(window, { key: '?', shiftKey: true });
    expect(
      screen.getByRole('dialog', { name: 'Keyboard Shortcuts' }),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // ES keyboard Shift+7 ('/') works; Ctrl+Alt+/ is blocked; AltGr producing '/' works
    fireEvent.keyDown(window, { key: '/', shiftKey: true });
    expect(useWorkbenchStore.getState().searchOpen).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.keyDown(window, { key: '/', ctrlKey: true, altKey: true });
    expect(useWorkbenchStore.getState().searchOpen).toBe(false);

    const altGrSlash = new KeyboardEvent('keydown', {
      key: '/',
      ctrlKey: true,
      altKey: true,
      bubbles: true,
    });
    Object.defineProperty(altGrSlash, 'getModifierState', {
      value: (mod: string) => mod === 'AltGraph',
    });
    window.dispatchEvent(altGrSlash);
    expect(useWorkbenchStore.getState().searchOpen).toBe(true);
  });

  it('closes ONLY the search dialog on a single Escape without cascading to annotations (I2)', () => {
    render(<ShortcutsHarness />);

    // Open annotations panel (A), then open search (/)
    fireEvent.keyDown(window, { key: 'a' });
    expect(useAnnotationStore.getState().panelOpen).toBe(true);

    fireEvent.keyDown(window, { key: '/' });
    expect(useWorkbenchStore.getState().searchOpen).toBe(true);
    const searchInput = screen.getByLabelText('Place or coordinates');

    // Press Escape while focused inside the search box: ONLY search closes
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(useWorkbenchStore.getState().searchOpen).toBe(false);
    expect(useAnnotationStore.getState().panelOpen).toBe(true);

    // Second Escape now closes the annotations panel
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useAnnotationStore.getState().panelOpen).toBe(false);
  });

  it('traps focus in ShortcutsModal and blocks background shortcuts while any modal is open (I3)', () => {
    render(<ShortcutsHarness />);

    // Open ShortcutsModal via '?'
    fireEvent.keyDown(window, { key: '?' });
    const dialog = screen.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    const closeBtn = screen.getByRole('button', { name: 'Close shortcuts help' });

    // Focus must enter the modal (not remain on BODY) and stay trapped on Tab
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(closeBtn);
    fireEvent.keyDown(closeBtn, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Background shortcuts must NOT fire behind ShortcutsModal
    fireEvent.keyDown(window, { key: '3' });
    fireEvent.keyDown(window, { key: 'm' });
    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: '/' });
    expect(useWorkbenchStore.getState().activeMode).toBe('globe');
    expect(useMeasureStore.getState().active).toBe(false);
    expect(useAnnotationStore.getState().panelOpen).toBe(false);
    expect(useWorkbenchStore.getState().searchOpen).toBe(false);

    // Escape closes ShortcutsModal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useWorkbenchStore.getState().shortcutsHelpOpen).toBe(false);

    // Background shortcuts must also be blocked while CameraFeedModal is open
    useWorkbenchStore.setState({
      cameraModalEntity: {
        type: 'Feature',
        id: 'cam-1',
        geometry: { type: 'Point', coordinates: [0, 0] },
        properties: {
          id: 'cam-1',
          providerId: 'public-cameras',
          category: 'cameras',
          label: 'Cam 1',
          timestamp: '2026-12-30T00:00:00.000Z',
          sourceAttribution: 'test',
          metadata: {},
        },
      },
    });
    fireEvent.keyDown(window, { key: '3' });
    fireEvent.keyDown(window, { key: 'm' });
    expect(useWorkbenchStore.getState().activeMode).toBe('globe');
    expect(useMeasureStore.getState().active).toBe(false);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useWorkbenchStore.getState().cameraModalEntity).toBeNull();
  });
});

describe('ES/EN localization store', () => {
  it('switches between en and es, updates document lang, persists cleanly, and localizes views (I1)', () => {
    expect(useLocaleStore.getState().locale).toBe('en');
    expect(document.documentElement.lang).toBe('en');

    useLocaleStore.getState().toggleLocale();
    expect(useLocaleStore.getState().locale).toBe('es');
    expect(document.documentElement.lang).toBe('es');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('es');
    expect(loadLocale()).toBe('es');

    localStorage.setItem(LOCALE_STORAGE_KEY, 'fr-invalid');
    expect(loadLocale()).toBe('en');

    // ShortcutsModal & ChronolocationPanel reflect Spanish labels immediately
    useWorkbenchStore.setState({ shortcutsHelpOpen: true, terrain3dEnabled: true });
    render(
      <>
        <ShortcutsModal />
        <ChronolocationPanel />
      </>,
    );
    expect(screen.getByRole('dialog', { name: 'Atajos de teclado' })).toBeInTheDocument();
    expect(screen.getByText('Acimut solar')).toBeInTheDocument();
    expect(
      screen.getByText(/El terreno 3D se pausa en Sol y Sombras/i),
    ).toBeInTheDocument();
  });
});
