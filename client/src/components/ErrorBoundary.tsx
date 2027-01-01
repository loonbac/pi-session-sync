import { Component, type ErrorInfo, type ReactNode } from "react";

type ErrorBoundaryState =
  | { kind: "ok" }
  | { kind: "crashed"; message: string; reportId: string | null };

export interface ErrorBoundaryProps {
  children: ReactNode;
  onError?: (error: Error, componentStack: string) => Promise<string | null> | void;
}

/**
 * Top-level React error boundary: turns uncaught render crashes into a
 * recoverable screen with the reported error ID instead of a blank page.
 */
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { kind: "ok" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      kind: "crashed",
      message: error?.message?.trim() || error?.name || "Error inesperado en la interfaz",
      reportId: null
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const maybePromise = this.props.onError?.(error, info.componentStack ?? "");
    if (maybePromise && typeof maybePromise.then === "function") {
      void maybePromise.then((id) => {
        if (!id) return;
        this.setState((prev) => (prev.kind === "crashed" ? { ...prev, reportId: id } : prev));
      });
    }
  }

  private handleRetry = (): void => {
    this.setState({ kind: "ok" });
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): ReactNode {
    if (this.state.kind === "ok") {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="flex min-h-dvh w-full items-center justify-center bg-canvas px-5 py-8 text-ink"
      >
        <div className="w-full max-w-[420px] rounded-[16px] border border-line bg-surface p-5 shadow-sm">
          <p className="text-[16px] font-semibold tracking-[-0.015em] text-ink">
            Ocurrió un error en la aplicación
          </p>
          <p className="mt-2 break-words text-[13.5px] leading-[1.45] text-muted">
            {this.state.message}
          </p>
          {this.state.reportId && (
            <p className="mt-2 font-mono text-[12px] text-muted">
              Registro: {this.state.reportId}
            </p>
          )}
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="rounded-[10px] bg-accent px-3.5 py-2 text-[13.5px] font-medium text-white"
            >
              Reintentar
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-[10px] border border-line bg-field px-3.5 py-2 text-[13.5px] font-medium text-ink"
            >
              Recargar
            </button>
          </div>
        </div>
      </div>
    );
  }
}
