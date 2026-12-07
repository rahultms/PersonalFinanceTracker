import React, { ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from './Button.tsx';
import { Card } from './Card.tsx';
import { getSafeErrorMessage, logUiError } from '../../utils/runtimeEnv.ts';

export const MAX_VIEW_SOFT_RETRIES = 2;

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
  onReload?: () => void;
}

export interface ErrorBoundaryState {
  hasError: boolean;
  retryCount: number;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private attemptedSoftRetries = 0;

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      retryCount: 0,
    };
  }

  public static getDerivedStateFromError(): Pick<ErrorBoundaryState, 'hasError'> {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    logUiError('view', error, errorInfo);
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
      logUiError('view', reloadError);
    }
  };

  private handleReset = (): void => {
    if (!this.state.hasError) {
      return;
    }

    const currentRetries = Math.max(this.state.retryCount, this.attemptedSoftRetries);
    if (currentRetries >= MAX_VIEW_SOFT_RETRIES) {
      this.handleReload();
      return;
    }

    const nextRetryCount = currentRetries + 1;
    this.attemptedSoftRetries = nextRetryCount;

    this.setState((prevState) => ({
      hasError: false,
      retryCount: Math.max(prevState.retryCount + 1, nextRetryCount),
    }));

    try {
      if (this.props.onReset) {
        this.props.onReset();
      }
    } catch (resetError) {
      logUiError('view', resetError);
      this.setState({ hasError: true });
    }
  };

  public render(): ReactNode {
    if (this.state.hasError) {
      const retryLimitReached =
        Math.max(this.state.retryCount, this.attemptedSoftRetries) >= MAX_VIEW_SOFT_RETRIES;

      return (
        <Card
          variant="error"
          padding="none"
          radius="3xl"
          role="alert"
          aria-live="assertive"
          className="p-8 my-8 text-center space-y-4 max-w-xl mx-auto shadow-sm"
        >
          <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 flex items-center justify-center mx-auto text-rose-600 dark:text-rose-400">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white tracking-tight">
            {this.props.fallbackTitle || 'Unable to display this view'}
          </h3>
          <p className="text-xs text-rose-800 dark:text-rose-300/90 max-w-md mx-auto leading-relaxed">
            {getSafeErrorMessage('view_render')}
          </p>
          <div className="pt-2">
            {retryLimitReached ? (
              <Button
                onClick={this.handleReload}
                variant="outline"
                size="sm"
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                className="border-rose-300 dark:border-rose-500/30 text-rose-700 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-500/10"
              >
                Reload Page
              </Button>
            ) : (
              <Button
                onClick={this.handleReset}
                variant="outline"
                size="sm"
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                className="border-rose-300 dark:border-rose-500/30 text-rose-700 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-500/10"
              >
                Reload View
              </Button>
            )}
          </div>
        </Card>
      );
    }

    return this.props.children;
  }
}
