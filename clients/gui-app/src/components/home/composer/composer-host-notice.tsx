import type { ReactNode } from "react";
import { AlertTriangle, Info, X } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useOlderHostUpdate } from "@/hooks/host/use-older-host-update";
import {
  HOST_REPAIR_NOTICE,
  HOST_UPDATE_SKEW_COPY,
} from "@/lib/host/version-skew-copy";

/**
 * The composer's host-placement slot.
 *
 * `refused` is the placement refusal: submit-time
 * re-validation refused to create. Nothing was created, the draft is
 * untouched, and this states why. It is deliberately inline rather than a
 * toast: a toast that scrolls away leaves the user pressing send again on a
 * composer that still looks fine.
 *
 * `mirror` is the mirror line: the host this agent starts on has a different
 * owner from a host already working in the task. On the start page of the
 * website it also says that the person's computer is offline or needs an update
 * (`awayComputerNotice`). It is information, not a blocker, so it is a status
 * rather than an alert.
 *
 * The G4 `repointed` kind used to share this slot. It is a toast now
 * (`toastRepointedStagingReset`), and only when the move actually reset
 * staged worktree/branch intent: a derivation move is informational, not a
 * blocker, and the persistent banner outlived the condition it described -
 * after a failover round trip it announced the user's own host as news.
 */
export interface ComposerHostNoticeState {
  readonly kind: "refused" | "mirror";
  readonly message: string;
  /** The start page binds the update action only for the computer named here. */
  readonly updateHostId?: string;
  /** Keep the notice visible while its check or primary action is pending. */
  readonly pending?: boolean;
  /** The primary remedy the notice offers, or `null` for none. */
  readonly action: ComposerHostNoticeAction | null;
  readonly secondaryActions?: readonly ComposerHostNoticeAction[];
}

export interface ComposerHostNoticeAction {
  readonly label: string;
  readonly onAction: () => void;
}

interface ComposerHostNoticeProps {
  readonly notice: ComposerHostNoticeState | null;
  readonly pendingNotice?: ComposerHostNoticeState | null;
  /** `null` for a notice that leaves by itself. */
  readonly onDismiss: (() => void) | null;
}

export function ComposerHostNotice(props: ComposerHostNoticeProps): ReactNode {
  const notice = props.pendingNotice ?? props.notice;
  if (notice === null) return null;
  if (notice.updateHostId !== undefined) {
    return (
      <ComputerUpdateNotice
        key={notice.updateHostId}
        hostId={notice.updateHostId}
        message={notice.message}
      />
    );
  }
  return <NoticeBody notice={notice} onDismiss={props.onDismiss} />;
}

function ComputerUpdateNotice(props: {
  readonly hostId: string;
  readonly message: string;
}): ReactNode {
  const update = useOlderHostUpdate(props.hostId);
  const waiting = update.remotePending || update.remoteRequested;
  const status = update.repairNotice ?? (waiting ? "check-in" : null);
  let message = update.failure?.message ?? props.message;
  if (status === "manual")
    message = `${props.message} Update Traycer on that computer.`;
  else if (status !== null) message = HOST_REPAIR_NOTICE[status];
  return (
    <NoticeBody
      notice={{
        kind: "mirror",
        message,
        pending: update.pending,
        action:
          status === null && update.writable
            ? { label: HOST_UPDATE_SKEW_COPY.action, onAction: update.update }
            : null,
      }}
      onDismiss={null}
    />
  );
}

function NoticeBody({
  notice,
  onDismiss,
}: {
  readonly notice: ComposerHostNoticeState;
  readonly onDismiss: (() => void) | null;
}): ReactNode {
  const refused = notice.kind === "refused";
  const Icon = refused ? AlertTriangle : Info;
  return (
    <div
      role={refused ? "alert" : "status"}
      data-testid="composer-host-notice"
      data-notice-kind={notice.kind}
      className={
        refused
          ? "relative flex w-full max-w-full min-w-0 items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm"
          : "relative flex w-full max-w-full min-w-0 items-start gap-2 rounded-md border border-border bg-foreground/5 px-3 py-2 text-ui-sm"
      }
    >
      <Icon
        className={
          refused
            ? "mt-0.5 size-4 shrink-0 text-warning-foreground"
            : "mt-0.5 size-4 shrink-0 text-muted-foreground"
        }
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <p className="min-w-0 text-foreground">{notice.message}</p>
        {notice.action === null ? null : (
          <Button
            type="button"
            variant="link"
            size="sm"
            data-testid="composer-host-notice-action"
            disabled={notice.pending}
            onClick={notice.action.onAction}
          >
            {notice.pending ? (
              <AgentSpinningDots
                className={undefined}
                testId="composer-host-notice-action-pending"
                variant="dots"
              />
            ) : null}
            {notice.action.label}
          </Button>
        )}
        {notice.secondaryActions?.map((action) => (
          <Button
            key={action.label}
            type="button"
            variant="link"
            size="sm"
            onClick={action.onAction}
          >
            {action.label}
          </Button>
        ))}
      </div>
      {notice.pending === true || onDismiss === null ? null : (
        <button
          type="button"
          aria-label="Dismiss"
          data-testid="composer-host-notice-dismiss"
          onClick={onDismiss}
          className="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
