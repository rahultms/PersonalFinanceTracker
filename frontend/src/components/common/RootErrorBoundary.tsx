import React, { ErrorInfo, ReactNode } from 'react';
import { getSafeErrorMessage, logUiError } from '../../utils/runtimeEnv.ts';

export interface RootErrorBoundaryProps {
  children: ReactNode;
  onReload?: () => void;
}

export interface RootErrorBoundaryState {
  hasError: boolean;
}

/**
 * Self-contained root React ErrorBoundary.
 * Intentionally avoids app providers, theme hooks, UI component wrappers,
 * animation libraries, and icon libraries so it can still render safely if
 * any provider or shared UI layer crashes.
 */
export class RootErrorBoundary extends React.Component<
  RootErrorBoundaryProps,
  RootErrorBoundaryState
> {
  constructor(props: RootErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
    };
  }

  public static getDerivedStateFromError(): RootErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    logUiError('root', error, errorInfo);
  }

  private handleReload = (): void => {
    try {
      if (this.props.onReload) {
        this.props.onReload();
        return;
      }
      if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
        window.location.reload();
      }
    } catch (reloadError) {
      logUiError('root', reloadError);
    }
  };

  public render(): ReactNode {
    if (this.state.hasError) {
      return (
        <main className="min-h-screen w-full flex items-center justify-center p-6 bg-slate-50 text-slate-900 dark:bg-[#07080D] dark:text-slate-100">
          <section
            role="alert"
            aria-live="assertive"
            aria-labelledby="root-error-boundary-heading"
            className="w-full max-w-md rounded-3xl border border-rose-200 bg-white p-8 text-center shadow-sm dark:border-rose-500/25 dark:bg-[#0F1118]"
          >
            <div
              aria-hidden="true"
              className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-200 bg-rose-50 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400"
            >
              <span className="text-xl font-bold leading-none">!</span>
            </div>
            <h1
              id="root-error-boundary-heading"
              className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white"
            >
              Application Error
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {getSafeErrorMessage('root_render')}
            </p>
            <div className="mt-6">
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-rose-300 bg-rose-50 px-5 py-2.5 text-sm font-semibold text-rose-700 transition-colors hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200 dark:hover:bg-rose-500/20"
              >
                Reload Page
              </button>
            </div>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
