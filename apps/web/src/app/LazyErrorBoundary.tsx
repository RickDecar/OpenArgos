import { Component, type ReactNode } from 'react';
import { buildCurrentPermalinkUrl } from '../features/permalink/usePermalinkSync';

/** Prevents a lazy chunk load failure from crashing the entire workbench. */
export class LazyErrorBoundary extends Component<
  { children: ReactNode; label: string; onReload?: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  private handleReload = () => {
    try {
      window.history.replaceState(null, '', buildCurrentPermalinkUrl());
    } catch {
      // ignore if history API is unavailable
    }
    if (this.props.onReload) {
      this.props.onReload();
    } else {
      window.location.reload();
    }
  };

  override render() {
    if (this.state.failed) {
      return (
        <div
          role="alert"
          className="pointer-events-auto absolute left-3 top-3 z-20 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-slate-950/95 px-3 py-2 font-mono text-xs text-rose-300 shadow-xl"
        >
          <span>Could not load {this.props.label}.</span>
          <button
            type="button"
            className="rounded border border-slate-700 px-2 py-0.5 text-slate-200 hover:border-sky-500"
            onClick={this.handleReload}
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
