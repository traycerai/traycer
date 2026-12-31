import { Component, type ErrorInfo, type ReactNode } from "react";
import { appLogger } from "@/lib/logger";

interface StatusRowChromeBoundaryState {
  readonly failed: boolean;
}

/**
 * Hide failed optional controls to keep the rest of the row usable.
 * Log the failure once so regressions remain visible. Host-backed controls
 * require a host runtime and Epic session. Window-local music needs neither.
 */
export class StatusRowChromeBoundary extends Component<
  { readonly label: string; readonly children: ReactNode },
  StatusRowChromeBoundaryState
> {
  constructor(props: { readonly label: string; readonly children: ReactNode }) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): StatusRowChromeBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    appLogger.warn(`[epic-status-row] ${this.props.label} failed to render`, {
      error: error.message,
      componentStack: info.componentStack ?? null,
    });
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
