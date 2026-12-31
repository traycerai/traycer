import { useWindowReloadRequest } from "@/components/layout/bridges/window-reload-context";
import { useUnsyncedWindowReload } from "@/components/layout/dialogs/use-unsynced-window-reload";
import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, House, RotateCw } from "lucide-react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { getClientAppVersion } from "@/lib/app-version";
import { WebViewLoadError } from "@/lib/deferred-component";
import { isWebApp } from "@/lib/mobile-app";
import { createReportIssueDraftContext } from "@/lib/report-issue-draft-context";
import type { ReportIssueErrorCapture } from "@/lib/report-issue-error-capture";

export interface AppErrorScreenProps {
  /** The thrown value, surfaced as a short technical detail for support. */
  readonly error: unknown;
  /**
   * Captured ONCE by the caller at catch time (a class boundary's
   * `componentDidCatch`, or an idempotent function-component adapter) via
   * `captureReportIssueError` - never derived here, since
   * that call mints an id and reports to Sentry, both of which must not
   * repeat on every re-render. `null` only when nothing was ever caught (this
   * component is never rendered in that state by either real caller, but the
   * type allows a synthetic/test render).
   */
  readonly capture: ReportIssueErrorCapture | null;
  /** Reload the renderer window (`window.location.reload()`). */
  readonly onRefresh: () => void;
  /** Navigate back to the root route and clear the error. */
  readonly onReturnToStart: () => void;
}

/**
 * Full-viewport fallback rendered when a renderer error escapes a feature's
 * own handling - both the router's `defaultErrorComponent` (route-tree crashes)
 * and the top-level `RootErrorBoundary` (provider crashes above the router)
 * render this so every uncaught error lands on one recognizable card instead
 * of a blank canvas. The supplied refresh runs only after the reload guard.
 *
 * On the website it also says when another version is live, whatever the error
 * was: a tab from before a release can miss a file of its own, and a reload is
 * the right advice for any other crash too.
 */
export function AppErrorScreen(props: AppErrorScreenProps): ReactNode {
  const loadFailed = props.error instanceof WebViewLoadError;
  const detail = loadFailed ? null : errorDetail(props.error);
  const reloadFromWindow = useWindowReloadRequest();
  const { requestReload, reloadDialog } = useUnsyncedWindowReload();
  const updated = useOtherVersionLive();
  const reloadPage = updated || loadFailed;
  const title = loadFailed
    ? "Traycer couldn't load this page"
    : "Something went wrong";
  const advice = loadFailed
    ? "Check your connection and reload."
    : "The app hit an unexpected error. Refreshing the window usually clears it; if it keeps happening, return to the Start Page and try again.";
  return (
    <div
      data-testid="app-error-screen"
      role="alert"
      className="flex min-h-safe-svh w-full items-center justify-center bg-background p-6 text-foreground"
    >
      <Card size="lg" className="w-full max-w-md">
        <CardContent className="flex flex-col items-center gap-4 text-center">
          <div className="flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle className="size-5" aria-hidden />
          </div>
          <div className="flex flex-col gap-1.5">
            <h1 className="text-title-md font-semibold text-foreground">
              {updated ? "Traycer was updated" : title}
            </h1>
            <p className="text-ui-sm text-muted-foreground">
              {updated ? "Reload to continue." : advice}
            </p>
          </div>
          {detail === null ? null : (
            <p
              // muted-fill-ok: weak tint delimited by its own border-border/60,
              // so a collapse degrades the panel rather than erasing it
              className="max-h-24 w-full overflow-auto rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-left font-mono text-code-xs break-words whitespace-pre-wrap text-muted-foreground"
            >
              {detail}
            </p>
          )}
          <div className="flex w-full flex-col gap-2 pt-1">
            <Button
              type="button"
              size="lg"
              className="w-full"
              onClick={() => {
                if (reloadPage) {
                  // The page's own reload, so the browser asks about unsaved
                  // work (`protectUnsyncedBrowserUnload`). `onRefresh` skips
                  // that question.
                  window.location.reload();
                  return;
                }
                (reloadFromWindow ?? requestReload)(props.onRefresh);
              }}
            >
              <RotateCw aria-hidden />
              {reloadPage ? "Reload" : "Refresh window"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full"
              onClick={props.onReturnToStart}
            >
              <House aria-hidden />
              Return to Start Page
            </Button>
            <ReportIssueAction
              context={createReportIssueDraftContext({
                title: "Something went wrong",
                // Real error text goes ONLY into `capture.cause`, never here -
                // this is the public GitHub-issue prefill.
                message: "The app hit an unexpected error.",
                code: null,
                source: "Traycer app",
                capture: props.capture,
              })}
              presentation="text"
              className="w-full"
            />
          </div>
        </CardContent>
      </Card>
      {reloadFromWindow === null ? reloadDialog : null}
    </div>
  );
}

/**
 * Whether the website now serves another version than this tab runs, asked once
 * when the screen appears. No answer, or a site that is not open, is a no.
 */
function useOtherVersionLive(): boolean {
  const [otherVersionLive, setOtherVersionLive] = useState(false);
  useEffect(() => {
    const running = getClientAppVersion();
    if (!isWebApp() || running === null) return;
    const controller = new AbortController();
    readLiveVersion(controller.signal).then(
      (live) => {
        if (live !== null && live !== running) setOtherVersionLive(true);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, []);
  return otherVersionLive;
}

const liveVersionSchema = z.object({
  open: z.literal(true),
  version: z.string().min(1),
});

/** The version the site serves this browser, or `null` when it names none. */
async function readLiveVersion(signal: AbortSignal): Promise<string | null> {
  const response = await fetch("/app-version.json", {
    cache: "no-store",
    signal,
  });
  const answer = liveVersionSchema.safeParse(await response.json());
  return response.ok && answer.success ? answer.data.version : null;
}

const MAX_DETAIL_LENGTH = 300;

/**
 * Best-effort one-line technical detail for the card. Returns the error
 * message (truncated) so support can identify the failure; never the stack or
 * any payload, keeping user content out of the surface.
 */
function errorDetail(error: unknown): string | null {
  const message = readErrorMessage(error);
  if (message === null) return null;
  const trimmed = message.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= MAX_DETAIL_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_DETAIL_LENGTH)}…`;
}

function readErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}
