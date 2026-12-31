import { reloadRendererWindow } from "@/lib/windows/browser-unload-protection";
import { Component, type ErrorInfo, type ReactNode } from "react";
import type { AppRouter } from "@/router";
import { AppErrorScreen } from "@/components/errors/app-error-screen";
import { returnToStartPage } from "@/components/errors/return-to-start-page";
import { appLogger } from "@/lib/logger";
import {
  captureReportIssueError,
  type ReportIssueErrorCapture,
} from "@/lib/report-issue-error-capture";
import { getClientAppVersion, getClientBuildRevision } from "@/lib/app-version";
import type { IRendererCrashTelemetryHost } from "@traycer-clients/shared/platform/runner-host";

interface RootErrorBoundaryProps {
  /** Router instance used to navigate to the start page from outside `RouterProvider`. */
  readonly router: AppRouter;
  readonly hasLocalHost?: boolean | undefined;
  readonly crashTelemetry?: IRendererCrashTelemetryHost | undefined;
  readonly children: ReactNode;
}

interface RootErrorBoundaryState {
  readonly error: unknown;
  readonly capture: ReportIssueErrorCapture | null;
}

/**
 * Top-level renderer catch-all. The router's `defaultErrorComponent` already
 * covers everything inside the route tree; this boundary sits ABOVE
 * `RouterProvider` so a crash in an app-wide provider (host stream, auth
 * lifecycle bridges) or in `RouterProvider` itself still lands on the shared
 * error card rather than a blank canvas. "Return to Start Page" drives the router
 * imperatively (the boundary renders outside React Router's context) and
 * clears the error so the root route can mount.
 */
export class RootErrorBoundary extends Component<
  RootErrorBoundaryProps,
  RootErrorBoundaryState
> {
  constructor(props: RootErrorBoundaryProps) {
    super(props);
    this.state = { error: null, capture: null };
  }

  static getDerivedStateFromError(error: unknown): RootErrorBoundaryState {
    return { error, capture: null };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    // Captured here (catch time), not in render: mints the correlation id /
    // fingerprint once and reports to Sentry - re-deriving in render would
    // re-mint and re-capture on every re-render.
    const capture = captureReportIssueError({
      error,
      componentStack: info.componentStack ?? null,
      errorCode: null,
      sourceAction: "App crash",
    });
    this.setState({ capture });
    void this.props.crashTelemetry
      ?.persist({
        appVersion: getClientAppVersion(),
        buildRevision: getClientBuildRevision(),
        componentStack: capture.cause.componentStack,
        correlationId: capture.correlationId,
        fingerprint: capture.fingerprint,
        timestamp: capture.cause.timestamp,
      })
      .catch((persistError: unknown) => {
        appLogger.warn("[renderer] failed to persist crash telemetry", {
          errorType:
            persistError instanceof Error
              ? persistError.name
              : typeof persistError,
        });
      });
    appLogger.errorSummary(
      "[renderer] uncaught error reached RootErrorBoundary",
      { componentStack: capture.cause.componentStack },
      error,
    );
  }

  private handleReturnToStart = (): void => {
    const { router } = this.props;
    // RouterProvider is unmounted, but other history subscribers still exist.
    // Start the recovery load before the tab bridge can replay the crashed route.
    const unsubscribe = router.history.subscribe((event) => {
      void router.load(event);
    });
    try {
      returnToStartPage(router, this.props.hasLocalHost ?? true);
    } finally {
      unsubscribe();
    }
    this.setState({ error: null });
  };

  private handleRefresh = (): void => {
    reloadRendererWindow();
  };

  override render(): ReactNode {
    if (this.state.error === null) {
      return this.props.children;
    }
    return (
      <AppErrorScreen
        error={this.state.error}
        capture={this.state.capture}
        onRefresh={this.handleRefresh}
        onReturnToStart={this.handleReturnToStart}
      />
    );
  }
}
