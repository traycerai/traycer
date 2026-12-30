import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useStore } from "zustand";
import type { TerminalSessionStoreHandle } from "@/stores/terminals/terminal-session-store";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { createReportIssueContext } from "@/lib/report-issue-context";
import type { TerminalConnectionOverlayState } from "./terminal-connection-overlay-state";

/**
 * Overlay surfaced over a terminal tile whose live stream is no longer
 * connected. Without it a dropped session reads as a live terminal - the stale
 * frame stays painted and xterm's local cursor keeps blinking, so the user types
 * into a dead PTY with no feedback. The overlay covers the grid without
 * stealing focus so the store can queue keys on a held stream.
 *
 * - `reconnecting` - the transport dropped and is re-dialing; transient, the
 *   session is expected back on its own.
 * - `recovering` - the session was found gone and is being respawned-and-resumed
 *   automatically (see `useTerminalSessionRecovery`).
 * - `lost` - automatic recovery gave up (the respawn kept failing); offer a
 *   manual retry ("reattachable" - the session may still exist).
 */
export interface TerminalConnectionOverlayProps {
  readonly state: TerminalConnectionOverlayState;
  readonly onReconnect: () => void;
  readonly testId: string;
}

export function TerminalConnectionOverlay(
  props: TerminalConnectionOverlayProps,
): ReactNode {
  const isLost = props.state === "lost";
  const isAlert = isLost;
  let content: ReactNode;
  if (isLost) {
    content = (
      <>
        <p className="max-w-md">
          This session disconnected and could not be restarted. It may have
          ended while the app was asleep.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onReconnect}
          >
            Reconnect
          </Button>
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Terminal session could not reconnect",
              message: "The terminal session could not be restarted.",
              code: null,
              source: "Terminal",
            })}
            presentation="text"
            className={undefined}
          />
        </div>
      </>
    );
  } else {
    const label =
      props.state === "recovering"
        ? "Reconnecting and resuming the session…"
        : "Reconnecting…";
    content = (
      <div className="flex items-center gap-2">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        <span>{label}</span>
      </div>
    );
  }
  return (
    <div
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-canvas/85 px-6 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
      role={isAlert ? "alert" : "status"}
      aria-live={isAlert ? "assertive" : "polite"}
      aria-busy={!isAlert}
    >
      {content}
    </div>
  );
}

export function TerminalInputLostNotice({
  handle,
}: {
  readonly handle: TerminalSessionStoreHandle;
}): ReactNode {
  const lostAt = useStore(handle.store, (state) =>
    state.status === "running" && state.connectionStatus === "open"
      ? state.lastInputLostAt
      : null,
  );
  if (lostAt === null) return null;
  return (
    <div
      role="alert"
      className="absolute inset-x-2 top-2 z-10 mx-auto flex w-fit items-center gap-2 rounded-md border bg-popover px-2 py-1 text-ui-sm text-popover-foreground shadow-sm"
    >
      <span>Some keys you typed while disconnected weren&apos;t sent.</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        onClick={() => handle.store.setState({ lastInputLostAt: null })}
      >
        <X />
      </Button>
    </div>
  );
}
