/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview ▸ The notices strip).
 * Update that file whenever this settings surface changes.
 */
import type { ComponentProps, ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { HostUpdateDrainGateRow } from "@/components/settings/host-scope/host-registry-updates";
import { HostNoticeBox } from "@/components/settings/panels/host-notice-box";
import { HostOverviewOperationCard } from "@/components/settings/panels/host-overview-operation-card";
import { ComputerNeededActions } from "@/components/host/computer-needed-actions";

/**
 * The strip between the Overview's tab bar and the open tab: what is happening
 * to this host right now, on every tab. It is under the bar so the bar stays
 * put from one host to the next.
 *
 * Top to bottom and only while each applies: the offline notice (with "Start
 * a sandbox" and "Connect a computer" under it while `computerNeeded`), the update
 * card (the host's own report), a failed update attempt and the account's wait
 * on open work. At rest
 * it draws nothing. There is only ever one wait on screen: the panel withholds the
 * account's once the host reports a wait of its own.
 *
 * Every piece is resolved by the panel - the page owns the queries, the
 * mutations and the dialogs these controls open - and arrives here as the
 * props of the component that draws it, or `null` where the page withholds it.
 */
export interface HostOverviewNoticesProps {
  readonly previousAccount?: ReactNode;
  /**
   * A local membership refusal offers Switch account even on a reachable
   * computer. Otherwise an offline notice carries the last update phase
   * while the computer is unreachable for a reason other than a restart.
   */
  readonly offlineNotice:
    | string
    | { readonly message: string; readonly onSwitchAccount: () => void }
    | null;
  /**
   * Reads the host's status again, drawn beside the offline notice, while a
   * failed status read is why Settings shows the host from its row alone.
   */
  readonly offlineRetry: (() => void) | null;
  /**
   * That status read is in flight. The retry stays pressable: a press joins
   * the read and wakes the host's waiting session.
   */
  readonly offlineRetryPending: boolean;
  /**
   * Traycer cloud serves and this host is a computer, not a sandbox: "Start a
   * sandbox" and "Connect a computer" go under the offline notice.
   */
  readonly computerNeeded: boolean;
  /**
   * The update operation the host reports, or `null` for none. A QUIET view
   * is `null` too: the card is for an operation, and when there is none the
   * answer card on Updates is the whole story (the landing banner hides on
   * the same predicate).
   */
  readonly operation: ComponentProps<typeof HostOverviewOperationCard> | null;
  /** The last update attempt was refused or failed, `null` for neither. */
  readonly updateFailure: {
    readonly message: string;
    /** `null` when pressing it could change nothing. */
    readonly onRetry: (() => void) | null;
  } | null;
  /**
   * The account's wait ("Waiting for 2 agents", Apply now). `null` for a host
   * with no account registry row, while the host can't be reached (it names
   * live work), and once the host reports a wait of its own.
   */
  readonly drainGate: ComponentProps<typeof HostUpdateDrainGateRow> | null;
}

export function HostOverviewNotices(
  props: HostOverviewNoticesProps,
): ReactNode {
  if (
    !props.previousAccount &&
    props.offlineNotice === null &&
    props.offlineRetry === null &&
    props.operation === null &&
    props.updateFailure === null &&
    props.drainGate === null
  ) {
    return null;
  }
  const notice = props.offlineNotice;
  const action = (
    <OfflineNoticeAction
      offlineNotice={notice}
      offlineRetry={props.offlineRetry}
      offlineRetryPending={props.offlineRetryPending}
    />
  );
  return (
    // `shrink-0`: on desktop it is pinned with the header rather than scrolled
    // away with a tab body, since its controls (Restart, Force update…, Apply
    // now) are the page's only ones with deadlines. On a phone the page
    // scrolls as one, and this scrolls with the header.
    <div
      className="flex shrink-0 flex-col gap-2 px-5 pt-3"
      data-testid="host-overview-notices"
    >
      {props.previousAccount}
      {notice === null ? (
        action
      ) : (
        <HostNoticeBox
          tone="note"
          testId="host-overview-offline-notice"
          alert={false}
          action={action}
        >
          {typeof notice === "string" ? notice : notice.message}
        </HostNoticeBox>
      )}
      {props.computerNeeded && props.offlineNotice !== null ? (
        <ComputerNeededActions placement={null} />
      ) : null}
      {props.operation === null ? null : (
        <HostOverviewOperationCard {...props.operation} />
      )}
      {props.updateFailure === null ? null : (
        <UpdateFailure {...props.updateFailure} />
      )}
      {props.drainGate === null ? null : (
        <HostUpdateDrainGateRow {...props.drainGate} />
      )}
    </div>
  );
}

function UpdateFailure(
  props: NonNullable<HostOverviewNoticesProps["updateFailure"]>,
): ReactNode {
  return (
    <HostNoticeBox
      tone="failure"
      testId="host-overview-update-failure"
      alert
      action={
        props.onRetry === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onRetry}
          >
            Try again
          </Button>
        )
      }
    >
      {props.message}
    </HostNoticeBox>
  );
}

function OfflineNoticeAction(
  props: Pick<
    HostOverviewNoticesProps,
    "offlineNotice" | "offlineRetry" | "offlineRetryPending"
  >,
): ReactNode {
  const notice = props.offlineNotice;
  if (notice !== null && typeof notice !== "string") {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={notice.onSwitchAccount}
      >
        Switch account
      </Button>
    );
  }
  if (props.offlineRetry === null) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={props.offlineRetry}
      aria-busy={props.offlineRetryPending}
      data-testid="host-overview-offline-retry"
    >
      {props.offlineRetryPending ? (
        <AgentSpinningDots
          className={undefined}
          testId="host-overview-offline-retry-pending"
          variant={undefined}
          tone="muted"
        />
      ) : null}
      Try again
    </Button>
  );
}
