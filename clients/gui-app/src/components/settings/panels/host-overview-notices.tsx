/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview ▸ The notices strip).
 * Update that file whenever this settings surface changes.
 */
import type { ComponentProps, ReactNode } from "react";
import { Info } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { HostUpdateDrainGateRow } from "@/components/settings/host-scope/host-registry-updates";
import { HostOverviewOperationCard } from "@/components/settings/panels/host-overview-operation-card";
import { ComputerNeededActions } from "@/components/host/computer-needed-actions";

/**
 * The strip between the Overview's header and its tab bar: what is happening
 * to this host right now, on every tab.
 *
 * Top to bottom and only while each applies: the offline notice (with "Start
 * a sandbox" and "Connect a computer" under it while `computerNeeded`), the update
 * card (the host's own report) and the account's wait on open work. At rest
 * it draws nothing, so a healthy, current host's header sits directly on the
 * tab bar. There is only ever one wait on screen: the panel withholds the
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
      className="flex shrink-0 flex-col gap-2 px-5 pb-3"
      data-testid="host-overview-notices"
    >
      {props.previousAccount}
      {notice === null ? (
        action
      ) : (
        <div
          className="flex items-start gap-2 rounded-md border border-border/60 bg-foreground/3 px-3 py-2.5 text-ui-sm text-muted-foreground"
          data-testid="host-overview-offline-notice"
        >
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            {typeof notice === "string" ? notice : notice.message}
          </span>
          {action}
        </div>
      )}
      {props.computerNeeded && props.offlineNotice !== null ? (
        <ComputerNeededActions placement={null} />
      ) : null}
      {props.operation === null ? null : (
        <HostOverviewOperationCard {...props.operation} />
      )}
      {props.drainGate === null ? null : (
        <HostUpdateDrainGateRow {...props.drainGate} />
      )}
    </div>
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
