import { useEffect } from 'react';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { useMeasureStore } from '../measure/useMeasureStore';
import { useAnnotationStore } from '../annotations/useAnnotationStore';
import { useTimelineStore } from '../timeline/useTimelineStore';
import { useWorkspaceStore } from '../workspace/useWorkspaceStore';

const NARROW_VIEWPORT_PX = 768;

/** Returns true when keyboard focus is inside a text-entry control. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

/**
 * Registers accessible global keyboard shortcuts without interfering with form inputs:
 * `/` search, `M` geodesic ruler, `A` annotations, `1/2/3` modes, `?` help, `Escape` dismiss.
 */
export function useKeyboardShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const wb = useWorkbenchStore.getState();

      if (e.key === 'Escape') {
        if (wb.shortcutsHelpOpen) {
          e.preventDefault();
          wb.setShortcutsHelpOpen(false);
        } else if (wb.cameraModalEntity) {
          e.preventDefault();
          wb.openCameraModal(null);
        } else if (wb.searchOpen) {
          e.preventDefault();
          wb.setSearchOpen(false);
        } else if (useAnnotationStore.getState().draft !== null) {
          e.preventDefault();
          useAnnotationStore.getState().cancelDraft();
        } else if (useMeasureStore.getState().active) {
          e.preventDefault();
          useMeasureStore.getState().setActive(false);
        } else if (useAnnotationStore.getState().panelOpen) {
          e.preventDefault();
          useAnnotationStore.getState().setPanelOpen(false);
        } else if (useTimelineStore.getState().open) {
          e.preventDefault();
          useTimelineStore.getState().setOpen(false);
        } else if (useWorkspaceStore.getState().open) {
          e.preventDefault();
          useWorkspaceStore.getState().setOpen(false);
        } else if (useWorkspaceStore.getState().selectedImportedRef) {
          e.preventDefault();
          useWorkspaceStore.getState().selectImportedFeature(null);
        } else if (wb.selectedRef) {
          e.preventDefault();
          wb.selectEntity(null);
        }
        return;
      }

      // Block background shortcuts while any modal dialog is active (WAI-ARIA modal).
      if (wb.shortcutsHelpOpen || wb.cameraModalEntity !== null) return;

      if (e.isComposing) return;
      const isAltGraph =
        typeof e.getModifierState === 'function' && e.getModifierState('AltGraph');
      const hasDisallowedModifier = e.metaKey || (!isAltGraph && (e.ctrlKey || e.altKey));
      if (hasDisallowedModifier || isEditableTarget(e.target)) return;

      if (e.key === '/') {
        e.preventDefault();
        wb.setSearchOpen(true);
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        wb.setShortcutsHelpOpen(!wb.shortcutsHelpOpen);
        return;
      }

      if (e.key === '1') {
        wb.setActiveMode('globe');
        return;
      }
      if (e.key === '2') {
        wb.setActiveMode('chronolocation');
        return;
      }
      if (e.key === '3') {
        wb.setActiveMode('wayback');
        return;
      }

      if (wb.activeMode !== 'globe') return;

      const lower = e.key.toLowerCase();
      if (lower === 'm') {
        const measure = useMeasureStore.getState();
        if (!measure.active) {
          wb.selectEntity(null);
          useAnnotationStore.getState().setPanelOpen(false);
          useTimelineStore.getState().setOpen(false);
          useWorkspaceStore.getState().setOpen(false);
          if (window.innerWidth < NARROW_VIEWPORT_PX) wb.setLayerPanelOpen(false);
        }
        measure.setActive(!measure.active);
      } else if (lower === 'a') {
        const annotations = useAnnotationStore.getState();
        if (!annotations.panelOpen) {
          useMeasureStore.getState().setActive(false);
          useTimelineStore.getState().setOpen(false);
          useWorkspaceStore.getState().setOpen(false);
          wb.selectEntity(null);
          if (window.innerWidth < NARROW_VIEWPORT_PX) wb.setLayerPanelOpen(false);
        }
        annotations.setPanelOpen(!annotations.panelOpen);
      } else if (lower === 't') {
        const timeline = useTimelineStore.getState();
        if (!timeline.open) {
          useMeasureStore.getState().setActive(false);
          useAnnotationStore.getState().setPanelOpen(false);
          useWorkspaceStore.getState().setOpen(false);
          if (window.innerWidth < NARROW_VIEWPORT_PX) wb.setLayerPanelOpen(false);
        }
        timeline.setOpen(!timeline.open);
      } else if (lower === 'w') {
        const workspace = useWorkspaceStore.getState();
        if (!workspace.open) {
          useMeasureStore.getState().setActive(false);
          useAnnotationStore.getState().setPanelOpen(false);
          useTimelineStore.getState().setOpen(false);
          if (window.innerWidth < NARROW_VIEWPORT_PX) wb.setLayerPanelOpen(false);
        }
        workspace.setOpen(!workspace.open);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
