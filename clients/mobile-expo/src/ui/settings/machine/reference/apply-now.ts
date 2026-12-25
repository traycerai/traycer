import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import { busyWorkPhrase } from "@/components/host/host-restart-copy";

// The pure half of the reference's `host-registry-updates.tsx`.

export function describeApplyNowConfirmation(input: {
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

export function sameBusyBreakdown(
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
