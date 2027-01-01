import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { UpdateProgressBar } from "@/components/host/update-progress-bar";
import {
  describeUpdateOperation,
  operationProgressBytes,
  operationProgressPercent,
  showsProgressBar,
  type UpdateFloorBlocker,
} from "@/components/home/host-update-operation-copy";
import {
  offersForceRestart,
  type FleetUpdateView,
  type FleetUpdateViewKind,
} from "@/lib/host/fleet-update/fleet-update-view";
import { cn } from "@/lib/utils";
import type { HostUpdateCompletion } from "@/hooks/host/use-host-update-completion";

/**
 * Share copy and force eligibility with the landing banner to keep both
 * surfaces consistent. Overview also acknowledges success.
 *
 * WHAT IT DOES NOT DO, which is the load-bearing half:
 *
 * Never lock the page from this card. Parked or failed attempts are when
 * people need overflow Restart and Diagnostics most. Version rows already
 * provide retry and Doctor provides diagnostics.
 * The panel owns dismissal and the timer so remounting cannot reset it.
 * Only success collapses automatically. Dismissing failure leaves Doctor
 * able to report the host record until expiry or replacement.
 * Restart makes the action named for activation debt directly accessible.
 * Force update can clear a staged wait that ordinary installs cannot.
 *
 * ## The same two controls now serve a THIRD source, and this file cannot tell
 *
 * The panel selects dispatch by attempt, capability and fallback facts.
 * Cached facts can outlive a route, so show only controls it supplies.
 */
export function HostOverviewOperationCard(props: {
  readonly view: FleetUpdateView;
  readonly hostName: string;
  /**
   * Opens the EXISTING force-restart confirmation. Never restarts directly —
   * the ellipsis on the button is a promise, and the confirmation is what
   * re-reads live work before anything happens.
   */
  readonly onForceRestart: (() => void) | null;
  /**
   * A live route can activate a supported attempt even remotely. An
   * idle automatic update can proceed without a dialog. Force requires
   * confirmation. For activation debt use the header's restart flow even
   * if a retained failure takes priority in the displayed message.
   */
  readonly onRestart: (() => void) | null;
  /**
   * Offer a force dialog for host.update.continue. It works even
   * without a staged version. Otherwise force host.update.install for
   * the busy host's staged version. Both require a live route and a
   * positive host-reported session count to offer force.
   */
  readonly onForceUpdate: (() => void) | null;
  /**
   * Reuse the update region's floor decision so the card agrees with
   * the choice between Update now and installation help.
   */
  readonly floorBlocker: UpdateFloorBlocker | null;
  /**
   * Direct installation-help action shown in the card when the CLI is the
   * `floorBlocker` on a tab other than Updates (where the Updates answer card's own
   * button is not visible). `null` on Updates and for every other blocker.
   */
  readonly onInstallationHelp?: (() => void) | null;
  readonly automaticActivation?: boolean;
  /**
   * The terminal-attempt acknowledgement (`useHostUpdateCompletion`), held by
   * the panel so this card's own mount and unmount never restart its timer.
   */
  readonly completion: HostUpdateCompletion;
  /**
   * The panel withheld this card's Restart / Force controls because THIS
   * machine's host was started in a terminal: each would reach the CLI and be
   * refused. The card then says, in this sentence, what does finish the
   * update (`hostForegroundUpdateLine`); `null` when nothing was withheld.
   * Decided by the panel, like every other control here.
   */
  readonly foregroundHeldFinish: string | null;
}): ReactNode {
  const { view, completion } = props;
  if (completion.dismissed) return null;

  const copy = describeUpdateOperation({
    view,
    hostName: props.hostName,
    floorBlocker: props.floorBlocker,
    automaticActivation: props.automaticActivation === true,
  });
  const percent = operationProgressPercent(view);
  const bytes = operationProgressBytes(view);
  const showProgress = showsProgressBar(view);
  return (
    <div
      // Announce phase changes here, with failures assertive as on landing.
      aria-live={copy.assertive ? "assertive" : "polite"}
      aria-label={copy.accessibleLabel}
      data-testid="host-overview-operation-card"
      className={cn(
        "flex flex-col gap-2 rounded-md border px-3 py-2 text-ui-sm",
        operationCardTone(view),
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span
          className="min-w-[min(100%,12rem)] flex-1"
          data-testid="host-overview-operation-phase"
        >
          {copy.primary}
          {/*
            `needsQualifiedMarker`, not `view.qualified` — a sentence that
            already reads "Last seen: …" must not also carry "(last known)".
          */}
          {copy.needsQualifiedMarker ? (
            <span
              className="ml-1 opacity-70"
              data-testid="host-overview-operation-qualified"
            >
              (last known)
            </span>
          ) : null}
        </span>
        {/* Measured bytes whenever the host reported them — including with no
            percentage, where the bar alone says nothing at all. */}
        {bytes === null ? null : (
          <span
            className="shrink-0 font-mono text-code-xs tabular-nums opacity-80"
            data-testid="host-overview-operation-bytes"
          >
            {bytes}
          </span>
        )}
        {percent === null ? null : (
          <span className="shrink-0 font-mono text-code-xs tabular-nums">
            {percent}%
          </span>
        )}
        {props.onRestart === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="default"
            className="shrink-0"
            onClick={props.onRestart}
            data-testid="host-overview-operation-restart"
          >
            Restart
          </Button>
        )}
        {/* `offersForceRestart` gates both forces on a positive, host-reported
            count; `ForceControl` picks which one. */}
        {offersForceRestart(view) ? (
          <ForceControl
            onForceUpdate={props.onForceUpdate}
            onForceRestart={props.onForceRestart}
          />
        ) : null}
        {props.onInstallationHelp === undefined ||
        props.onInstallationHelp === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={props.onInstallationHelp}
            data-testid="host-overview-operation-installation-help"
          >
            Show installation help
          </Button>
        )}
        {completion.dismiss === null ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            className="shrink-0"
            onClick={completion.dismiss}
            data-testid="host-overview-operation-dismiss"
          >
            <X className="size-3" aria-hidden />
          </Button>
        )}
      </div>
      {props.foregroundHeldFinish === null ? null : (
        <p data-testid="host-overview-operation-foreground">
          {props.foregroundHeldFinish}
        </p>
      )}
      {showProgress ? (
        <UpdateProgressBar
          percent={percent}
          label={copy.accessibleLabel}
          className={undefined}
        />
      ) : null}
    </div>
  );
}

/**
 * The card's tone, by what the update is doing: info while it runs, warning
 * while it waits on someone, destructive when it failed, success when it
 * landed. A view the page can no longer vouch for (`unknown`, or `qualified`)
 * stays neutral, because a tone is a claim about the present. A failure is the
 * exception: the host still holds that record, so it stays true after contact
 * is lost, and it kept its red before this table existed.
 *
 * `bg-foreground/5`, never `bg-muted`, for the neutral arm: this card sits on
 * the raised Overview surface, where every preset theme's dark variant
 * collapses `--muted` into the card colour and the fill would simply vanish.
 */
const NEUTRAL_TONE = "border-border/60 bg-foreground/5";
const INFO_TONE = "border-info/30 bg-info/10 text-info-foreground";
const WARNING_TONE = "border-warning/30 bg-warning/10 text-warning-foreground";

const OPERATION_CARD_TONE: Record<FleetUpdateViewKind, string> = {
  updating: INFO_TONE,
  downloading: INFO_TONE,
  preparing: INFO_TONE,
  applying: INFO_TONE,
  restarting: INFO_TONE,
  reconnecting: INFO_TONE,
  verifying: INFO_TONE,
  "waiting-for-work": WARNING_TONE,
  "waiting-to-activate": WARNING_TONE,
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  complete: "border-success/30 bg-success/10 text-success-foreground",
  "finalizing-record": NEUTRAL_TONE,
  "verification-refused": NEUTRAL_TONE,
  unavailable: NEUTRAL_TONE,
  idle: NEUTRAL_TONE,
  unknown: NEUTRAL_TONE,
};

function operationCardTone(view: FleetUpdateView): string {
  // A failure keeps its red however the page holds it: read live, qualified,
  // or retained as the last phase of a view that aged into `unknown`. The
  // picker's retained word for it ("update failed") is the same claim.
  const described = view.kind === "unknown" ? view.lastKnownKind : view.kind;
  if (described === "failed") return OPERATION_CARD_TONE.failed;
  if (view.qualified) return NEUTRAL_TONE;
  return OPERATION_CARD_TONE[view.kind];
}

/**
 * Prefer Force update when available. A staged wait may have no attempt
 * to restart. Both buttons open confirmations because forcing the
 * operation can end work. Use destructive styling.
 */
function ForceControl(props: {
  readonly onForceUpdate: (() => void) | null;
  readonly onForceRestart: (() => void) | null;
}): ReactNode {
  if (props.onForceUpdate !== null) {
    return (
      <Button
        type="button"
        size="sm"
        variant="destructive"
        className="shrink-0"
        onClick={props.onForceUpdate}
        data-testid="host-overview-operation-force-update"
      >
        Force update…
      </Button>
    );
  }
  if (props.onForceRestart === null) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="destructive"
      className="shrink-0"
      onClick={props.onForceRestart}
      data-testid="host-overview-operation-force-restart"
    >
      Force restart…
    </Button>
  );
}
