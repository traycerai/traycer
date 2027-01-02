import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { WebViewLoadError } from "@/lib/deferred-component";
import { appLogger } from "@/lib/logger";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";

interface TileErrorBoundaryProps {
  /** Tile identity - keys the log line and clears a stuck error on re-point. */
  readonly instanceId: string;
  /**
   * Any value whose identity change means "this tile was replaced" (the tile
   * node's instance id): a crash that belonged to the previous tile is
   * cleared and the body retried, so opening different content in the pane is
   * itself a recovery. Keep it to a value that changes on replacement ONLY - a
   * key that churns on ordinary re-renders would retry (and re-capture) a
   * deterministic crash on every one of them.
   */
  readonly resetKey: unknown;
  readonly onReload?: () => void;
  readonly children: ReactNode;
}

interface TileErrorBoundaryState {
  readonly error: Error | null;
}

const CLEARED: TileErrorBoundaryState = { error: null };

/**
 * Catch body errors inside each tile so a fallback leaves siblings mounted.
 *
 * Hosted (chat/terminal) tiles already render under `HostedTileBodyBoundary`
 * at the surface-host seam; this boundary sits inside the tile providers, so it
 * catches a body throw first and finer, while that outer boundary still covers
 * a throw from the provider wrappers above it.
 */
export class TileErrorBoundary extends Component<
  TileErrorBoundaryProps,
  TileErrorBoundaryState
> {
  constructor(props: TileErrorBoundaryProps) {
    super(props);
    this.state = CLEARED;
  }

  static getDerivedStateFromError(error: Error): TileErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Captured at catch time, once per error (mints the correlation id and
    // reports to Sentry) - never in render, which re-runs.
    const capture = captureReportIssueError({
      error,
      componentStack: info.componentStack ?? null,
      errorCode: null,
      sourceAction: "Canvas tile",
    });
    appLogger.errorSummary(
      "[epic-canvas] tile crashed",
      {
        instanceId: this.props.instanceId,
        componentStack: capture.cause.componentStack,
      },
      error,
    );
  }

  override componentDidUpdate(prev: TileErrorBoundaryProps): void {
    if (this.state.error !== null && prev.resetKey !== this.props.resetKey) {
      this.setState(CLEARED);
    }
  }

  private readonly reload = (): void => {
    if (this.state.error instanceof WebViewLoadError) {
      // The page keeps a failed download for its whole life. Its own reload,
      // so the browser asks about unsaved work.
      window.location.reload();
      return;
    }
    this.props.onReload?.();
    this.setState(CLEARED);
  };

  override render(): ReactNode {
    if (this.state.error === null) {
      return this.props.children;
    }
    const loadFailed = this.state.error instanceof WebViewLoadError;
    return (
      <div
        role="alert"
        data-testid={`tile-error-${this.props.instanceId}`}
        className={cn(
          "flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas p-6 text-center",
        )}
      >
        <div className="text-ui font-medium text-foreground">
          {loadFailed ? "This tab couldn't load." : "This tab hit an error."}
        </div>
        <div className="max-w-md text-ui-sm text-muted-foreground">
          {loadFailed
            ? "Check your connection and reload Traycer."
            : "The rest of your tabs are unaffected. Reload to rebuild this one."}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={this.reload}>
          Reload
        </Button>
      </div>
    );
  }
}

export function CanvasTileErrorBoundary({
  node,
  children,
}: {
  readonly node: EpicCanvasTileRef;
  readonly children: ReactNode;
}): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  return (
    <TileErrorBoundary
      instanceId={node.instanceId}
      resetKey={node.instanceId}
      onReload={() => {
        if (isMarkdownArtifactKind(node.type)) {
          handle?.store.getState().retryArtifactBody(node.id);
        }
      }}
    >
      {children}
    </TileErrorBoundary>
  );
}
