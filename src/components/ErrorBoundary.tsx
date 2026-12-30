"use client";

import { AlertCircle, RefreshCw } from "lucide-react";
import React from "react";

interface Props {
  panelName: string;
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class PanelErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || "Unexpected display error." };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="my-4 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-4 text-start"
        >
          <div className="flex items-start gap-3">
            <AlertCircle
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--status-danger)]"
              strokeWidth={1.75}
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                {this.props.panelName} failed to render
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">{this.state.message}</p>
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: "" })}
                className="press-feedback mt-3 inline-flex min-h-[40px] items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                Reload Panel
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
