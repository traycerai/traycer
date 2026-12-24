import { useRef, useState } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";

import { HostRestartSessions } from "@/components/host/host-restart-sessions";

/** The host's answer that it cannot restart yet, and the force it leaves. */
export interface RestartHostBusy {
  readonly message: string;
  readonly isForcing: boolean;
  readonly onForce: () => void;
}

interface RestartHostConfirmDialogProps {
  readonly hostId: string | null;
  readonly open: boolean;
  /** `null` until the host was asked and did not restart. */
  readonly busy: RestartHostBusy | null;
  /** The ask itself is running, whether first or again. */
  readonly isPending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Asks the host to restart; asks again while `busy`. */
  readonly onConfirm: () => void;
}

/**
 * The one window a host restart is asked for in. A host that is busy keeps it
 * open, and says so in it.
 *
 * Force restart ends running work, so nothing leads to it: it is drawn only
 * once the host was asked, in a row of its own at the other side from the
 * button just pressed, which stays where it was and only asks again. The
 * focus stays there too.
 */
export function RestartHostConfirmDialog(props: RestartHostConfirmDialogProps) {
  // What was asked stays on screen while the window closes.
  const [shownBusy, setShownBusy] = useState(props.busy);
  if (props.open && shownBusy !== props.busy) setShownBusy(props.busy);
  const busy = props.open ? props.busy : shownBusy;
  const navigationCloseRef = useRef(false);
  const acting = props.isPending || busy?.isForcing === true;
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={props.open}
      onOpenChange={props.onOpenChange}
      onCloseAutoFocus={(event) => {
        if (!navigationCloseRef.current) return;
        navigationCloseRef.current = false;
        event.preventDefault();
      }}
      title={busy === null ? "Restart host?" : "Host is busy"}
      description={
        <span aria-live="polite">
          {busy === null
            ? "Restarting will stop in-progress agents, end any running terminal sessions, and cancel in-flight requests against this host."
            : busy.message}
        </span>
      }
      cascadeSummary={null}
      actionLabel={busy === null ? "Restart host" : "Try again"}
      tone={busy === null ? "danger" : "neutral"}
      isPending={props.isPending}
      childActionPending={busy?.isForcing === true}
      onConfirm={props.onConfirm}
    >
      {props.open && props.hostId !== null ? (
        <HostRestartSessions
          hostId={props.hostId}
          disabled={acting}
          onNavigate={() => {
            navigationCloseRef.current = true;
            props.onOpenChange(false);
          }}
        />
      ) : null}
      {busy === null ? null : (
        <div className="flex border-t border-border/60 px-5 py-3">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={acting}
            onKeyDown={(event) => {
              // A key still held from the press before is no answer to this.
              if (event.repeat) event.preventDefault();
            }}
            onClick={() => {
              // Still drawn for a moment after the window was answered.
              if (props.open) busy.onForce();
            }}
            data-testid="host-busy-force"
          >
            {busy.isForcing ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Force restart
          </Button>
        </div>
      )}
    </ConfirmDestructiveDialog>
  );
}
