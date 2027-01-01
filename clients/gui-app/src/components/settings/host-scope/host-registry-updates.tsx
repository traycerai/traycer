import { useState, type ReactNode } from "react";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { cn } from "@/lib/utils";
import type { UpdateHostVersionPolicyMutation } from "@/components/settings/host-scope/use-host-registry-update-mutation";
import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import { busyWorkPhrase } from "@/components/host/host-restart-copy";
import { deriveUpdateAffordance } from "@/components/settings/panels/my-hosts-model";
import { HOST_UPDATE_PENDING_LABEL } from "@/lib/host/version-skew-copy";
import type { HostRowVersionFacts } from "@/components/settings/hosts/hosts-page-model";

/**
 * The auto-update policy switch.
 *
 * On the Overview's Updates tab, apart from the drain gate below, which sits in
 * the notices strip under the tab bar, and the split is about urgency rather
 * than topic. This is a preference someone sets once and forgets, so it belongs
 * with the other settings a person opens Updates to find; "Apply now — ends N
 * sessions" appears only while an update is genuinely blocked on open
 * sessions, and hiding THAT behind a tab would bury the one control here with a
 * deadline on it.
 *
 * Works without a live session on purpose: the policy is stored in the
 * account's host registry and the host reads it on its next check-in, which is
 * what keeps an offline host's Overview useful instead of blank.
 *
 * The DRAIN half is the exception, and it is deliberate. "Waiting for N
 * sessions" and "Apply now — ends N sessions" name a count and then destroy
 * that many sessions, so the count has to come from a live read of the host
 * (`liveBusySessionCount`) rather than from the registry row beside it. It used
 * to come from the cloud DTO, where it could be a lease-interval stale; a host
 * with no live source now shows no drain state at all, which is the only
 * honest answer and — since ending sessions needs a reachable host anyway — not
 * a capability anyone loses.
 */
export function HostAutoUpdateRow(props: {
  readonly item: HostListItem;
  readonly mutation: UpdateHostVersionPolicyMutation;
  /**
   * The server's verdict on this person writing the host's policy
   * (`hostPolicyWritable`): `false` shows the stored value with nothing to
   * change it.
   */
  readonly writable: boolean;
  /**
   * The Hosts page's update facts for this host, from its environment host
   * list record, which every update answer writes in its own turn: the
   * switch, the version line and the pending tag all read them. `null` reads
   * the registry item instead.
   */
  readonly facts: HostRowVersionFacts | null;
  /** Row chrome is the caller's, since the two rows now sit in different boxes. */
  readonly className: string;
}): ReactNode {
  const { item, mutation, facts } = props;
  const isAuto =
    facts === null ? item.updatePolicy === "auto" : facts.autoUpdate;
  const updateAsked =
    facts === null ? item.status.updateState === "pending" : facts.updateAsked;
  const line = facts === null ? null : facts.line;
  const installed = facts?.currentVersion ?? item.status.appVersion;
  let status: ReactNode = null;
  if (line !== null) {
    status = (
      <span
        className="text-ui-xs text-muted-foreground"
        data-testid={`host-update-line-${item.hostId}`}
      >
        {line}
      </span>
    );
  } else if (updateAsked) {
    status = (
      <span
        className="shrink-0 rounded-sm border border-warning/30 bg-warning/10 px-1.5 py-px text-ui-xs text-warning-foreground"
        data-testid={`host-update-pill-${item.hostId}`}
      >
        {HOST_UPDATE_PENDING_LABEL}
      </span>
    );
  }

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2",
        props.className,
      )}
    >
      <Switch
        checked={isAuto}
        disabled={mutation.isPending || !props.writable}
        onCheckedChange={(checked) => {
          mutation.mutate({
            updatePolicy: checked ? "auto" : "manual",
            desiredVersion: undefined,
            force: undefined,
          });
        }}
        aria-label={isAuto ? "Turn off auto-update" : "Turn on auto-update"}
        data-testid={`host-auto-update-${item.hostId}`}
      />
      {/* The basis is the least room the text takes beside the badge: with
          less, the badge wraps under it. It is 12rem, or whatever is left
          beside the switch and the gap (2.75rem) when that is less, so the
          text never pushes the switch off its line. */}
      <div className="min-w-0 grow basis-[min(12rem,100%_-_2.75rem)]">
        <p className="text-ui-sm font-medium text-foreground">
          {facts === null ? "Auto-update" : "Update automatically"}
        </p>
        {/* The host reconciles policy on both local and remote machines.
            The local CLI bridge does not apply this policy. Quote the slower
            credential refresh bound (~10 min) because a room nudge is
            uncertain. */}
        <HostUpdateCheckInLine />
      </div>
      {facts !== null && installed !== null ? (
        <div
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-full border border-border/60 bg-foreground/5 px-2.5 py-1 text-ui-xs"
          data-testid={`host-version-pill-${item.hostId}`}
        >
          <span className="font-medium text-foreground tabular-nums">{`Traycer ${installed}`}</span>
          {status}
        </div>
      ) : (
        status
      )}
    </div>
  );
}

export function HostUpdateCheckInLine(): ReactNode {
  return (
    <p className="text-ui-xs text-muted-foreground">
      Applied on this host&apos;s next check-in — within ~10 minutes, and only
      when no sessions are running.
    </p>
  );
}

/**
 * Keep the optional drain gate separate so it cannot dictate the layout
 * of the always-visible update row.
 */
export function HostUpdateDrainGateRow(props: {
  readonly item: HostListItem;
  readonly mutation: UpdateHostVersionPolicyMutation;
  /** See `HostAutoUpdateRow`. */
  readonly writable: boolean;
  /**
   * Open work blocking the drain, from `host.status` over the live
   * connection. `null` when this client has no live read of the host — NOT
   * zero.
   *
   * The DISPLAY read. It drives the labels and nothing else.
   */
  readonly liveBusySessionCount: number | null;
  /**
   * Typed split of that total, or `null` when the host did not say. Names
   * kinds on the button when present; count copy is retained otherwise.
   */
  readonly liveBusyBreakdown: HostBusyBreakdown | null;
  /**
   * The same count from a SETTLED read — nothing in flight, not aged out.
   * Drives the drain force's arm/confirm path, which needs a number it can
   * stand behind rather than one that is merely the best available.
   */
  readonly settledBusySessionCount: number | null;
  /**
   * The settled typed split, or `null` when the host did not say / the read
   * is not settled. Captured on arm with the count so a same-total category
   * swap (2 agents → 2 terminals) is a moved promise, not a confirm.
   */
  readonly settledBusyBreakdown: HostBusyBreakdown | null;
  /**
   * THIS machine's host was started in a terminal: applying the update would
   * restart it, which nothing here may do, so Apply now gives way to the
   * sentence saying what finishes it (`hostForegroundUpdateLine`) - the same
   * one Update now and the version rows show. `null` otherwise, and always for
   * another machine's host.
   */
  readonly foregroundUpdateLine: string | null;
}): ReactNode {
  const { item, mutation } = props;
  const affordance = deriveUpdateAffordance({
    updateState: item.status.updateState,
    liveBusySessionCount: props.liveBusySessionCount,
    liveBusyBreakdown: props.liveBusyBreakdown,
  });
  if (affordance.applyNowLabel === null) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-warning-foreground"
      data-testid={`host-update-drain-gate-${item.hostId}`}
    >
      <p className="min-w-0 flex-1 text-ui-sm">
        {affordance.waitingForSessionsLabel ??
          "Waiting for open sessions before applying."}
      </p>
      <ApplyNowControl
        hostId={item.hostId}
        label={affordance.applyNowLabel}
        mutation={mutation}
        writable={props.writable}
        settledBusySessionCount={props.settledBusySessionCount}
        settledBusyBreakdown={props.settledBusyBreakdown}
        foregroundUpdateLine={props.foregroundUpdateLine}
      />
    </div>
  );
}

/**
 * Applying the pending update ends live agent and terminal sessions.
 * Require explicit confirmation before bypassing the wait.
 */
function ApplyNowControl(props: {
  readonly hostId: string;
  readonly label: string;
  readonly mutation: UpdateHostVersionPolicyMutation;
  /** See `HostAutoUpdateRow`. */
  readonly writable: boolean;
  /**
   * Only a settled host.status count can authorize force. The label may
   * retain a stale count during refetch.
   */
  readonly settledBusySessionCount: number | null;
  /**
   * Even at the same total, swapping agents for terminals changes what
   * will end. A null breakdown means unknown.
   */
  readonly settledBusyBreakdown: HostBusyBreakdown | null;
  /** See `HostUpdateDrainGateRow`. */
  readonly foregroundUpdateLine: string | null;
}): ReactNode {
  const { hostId, label, mutation } = props;
  // Capture the host on open. A local or cross-window switch can rebind
  // the props before confirmation.
  const [armedHostId, setArmedHostId] = useState<string | null>(null);
  // Confirm against the count and categories shown when armed. A lost
  // display can unmount the dialog, but a refetch keeps the old label
  // visible while withdrawing the settled count. Refuse in that window.
  const [armedCount, setArmedCount] = useState<number | null>(null);
  const [armedBreakdown, setArmedBreakdown] =
    useState<HostBusyBreakdown | null>(null);
  if (armedHostId !== null && !props.writable) setArmedHostId(null);
  const open = armedHostId !== null && props.writable;
  const targetMoved = armedHostId !== null && armedHostId !== hostId;
  // `null` covers "the live source is gone", "it never reported", and "a
  // replacement read is in flight" — the same answer in all three: we cannot
  // currently stand behind the number. A lost breakdown is the same: null is
  // not a zero object.
  const countMoved =
    open &&
    (props.settledBusySessionCount === null ||
      props.settledBusySessionCount !== armedCount);
  const breakdownMoved =
    open && !sameBusyBreakdown(armedBreakdown, props.settledBusyBreakdown);
  const refuse = targetMoved || countMoved || breakdownMoved;

  return (
    <>
      {/* A terminal-launched host is outside our restart control. */}
      {props.foregroundUpdateLine === null ? (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={() => {
            setArmedHostId(hostId);
            setArmedCount(props.settledBusySessionCount);
            setArmedBreakdown(props.settledBusyBreakdown);
          }}
          // Avoid opening a dialog with a count we cannot confirm.
          disabled={
            mutation.isPending ||
            props.settledBusySessionCount === null ||
            !props.writable
          }
          data-testid={`host-apply-now-trigger-${hostId}`}
        >
          {label}
        </Button>
      ) : (
        <p
          className="min-w-0 text-ui-sm"
          data-testid={`host-apply-now-foreground-${hostId}`}
        >
          {props.foregroundUpdateLine}
        </p>
      )}
      {/* A dialog armed before the run began stays up, refusing with the same
          sentence: the person asked for this, and closing it unexplained would
          read as the click having been lost. */}
      <ConfirmDestructiveDialog
        blockedReason={props.foregroundUpdateLine}
        open={open}
        onOpenChange={(next) => {
          if (!next) setArmedHostId(null);
        }}
        title="Apply the update now?"
        description={describeApplyNowConfirmation({
          targetMoved,
          countMoved,
          breakdownMoved,
          armedCount,
          currentCount: props.settledBusySessionCount,
          armedBreakdown,
          currentBreakdown: props.settledBusyBreakdown,
        })}
        cascadeSummary={null}
        actionLabel="Apply now"
        isPending={mutation.isPending}
        onConfirm={() => {
          // Never retarget consent to different work or a different host.
          if (refuse || !props.writable) return;
          mutation.mutate(
            { updatePolicy: undefined, desiredVersion: undefined, force: true },
            { onSuccess: () => setArmedHostId(null) },
          );
        }}
      />
    </>
  );
}

/**
 * Explain the refusal and how to retry. Use the current count and split
 * to distinguish lost visibility during refetch from actual changes.
 */
function describeApplyNowConfirmation(input: {
  readonly targetMoved: boolean;
  readonly countMoved: boolean;
  readonly breakdownMoved: boolean;
  readonly armedCount: number | null;
  readonly currentCount: number | null;
  readonly armedBreakdown: HostBusyBreakdown | null;
  readonly currentBreakdown: HostBusyBreakdown | null;
}): string {
  if (input.targetMoved) {
    return "The host this was aimed at is no longer the one selected. Close this and try again on the host you mean.";
  }
  if (input.countMoved || input.breakdownMoved) {
    const lost =
      input.currentCount === null ||
      (input.armedBreakdown !== null && input.currentBreakdown === null);
    if (lost) {
      return input.armedBreakdown === null
        ? "We can't currently see how many sessions are open on this host, so we can't say what applying now would end. Close this and try again once the count is back."
        : "We can't currently see what is working on this host, so we can't say what applying now would end. Close this and try again once that is visible again.";
    }
    if (input.breakdownMoved) {
      const was =
        input.armedBreakdown === null
          ? `${input.armedCount} sessions`
          : (busyWorkPhrase(input.armedBreakdown) ?? "that work");
      return `The work applying now would end changed since you opened this — it is no longer ${was}. Close this and try again so you can see what applying now would end.`;
    }
    return `The number of open sessions changed since you opened this — it is no longer ${input.armedCount}. Close this and try again so you can see what applying now would end.`;
  }
  return "This ends every open terminal and agent session on this host so the update can apply immediately. Sessions can be reopened once the host is back.";
}

function sameBusyBreakdown(
  left: HostBusyBreakdown | null,
  right: HostBusyBreakdown | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.workingAgents === right.workingAgents &&
    left.activeTerminalAgents === right.activeTerminalAgents &&
    left.busyTerminals === right.busyTerminals
  );
}
