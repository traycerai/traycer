import type { HostStatusUpdateOperation } from "@traycer/protocol/host/status/index";
import type { HostUpdateDispatchSlot } from "@/components/settings/panels/host-service-write-latch-store";
import {
  holdsLifecycleGate,
  isRecordObservation,
  type FleetUpdateAttemptPosition,
  type FleetUpdateObservation,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";

// The pure decisions of the reference's `host-overview-panel.tsx`.

export interface BoundDispatchOffer {
  readonly intent: "activate" | "continue";
  readonly attemptId: string;
  readonly attemptPosition: FleetUpdateAttemptPosition | null;
  readonly targetVersion: string | null;
  readonly blockingSessionCount: number | null;
}

export interface BoundDispatchConfirmation extends BoundDispatchOffer {
  readonly fromUpdateRow: boolean;
}

export function deriveActivationAutoOpen(input: {
  readonly usable: boolean;
  readonly gateArmed: boolean;
  readonly supported: boolean;
  readonly dispatch: HostUpdateDispatchSlot | null;
  readonly incarnation: string;
  readonly view: FleetUpdateView | null;
}): BoundDispatchOffer | null {
  const { dispatch, view } = input;
  if (!input.usable || input.gateArmed || !input.supported) return null;
  if (dispatch === null || !dispatch.seen) return null;
  if (dispatch.incarnation !== input.incarnation) return null;
  if (view === null || view.kind !== "waiting-to-activate") return null;
  if (view.attemptId !== dispatch.attemptId) return null;
  return {
    intent: "activate",
    attemptId: dispatch.attemptId,
    attemptPosition: view.attemptPosition,
    targetVersion: view.targetVersion,
    blockingSessionCount: view.blockingSessionCount,
  };
}

export function updateHoldsLifecycleGate(input: {
  readonly view: FleetUpdateView | null;
  readonly observation: FleetUpdateObservation | null;
  readonly peerReportedOperation: HostStatusUpdateOperation | null;
}): boolean {
  const { view, observation } = input;
  if (view === null || observation === null) return false;
  if (isRecordObservation(observation)) return holdsLifecycleGate(view);
  if (input.peerReportedOperation === null) return view.kind === "updating";
  return holdsLifecycleGate(view);
}

export function deriveAttemptControl(input: {
  readonly usable: boolean;
  readonly view: FleetUpdateView | null;
  readonly canActivate: boolean;
  readonly canContinue: boolean;
}): BoundDispatchOffer | null {
  const view = input.view;
  if (!input.usable || view === null) return null;
  const attemptId = view.attemptId;
  if (attemptId === null) return null;
  const identity = {
    attemptId,
    attemptPosition: view.attemptPosition,
    targetVersion: view.targetVersion,
    blockingSessionCount: view.blockingSessionCount,
  };
  if (view.kind === "waiting-to-activate" && input.canActivate) {
    return { intent: "activate", ...identity };
  }
  if (view.kind === "waiting-for-work" && input.canContinue) {
    return { intent: "continue", ...identity };
  }
  return null;
}

export function boundDispatchMessage(
  offer: BoundDispatchConfirmation,
  hostName: string,
): string {
  const target =
    offer.targetVersion === null ? "The update" : `v${offer.targetVersion}`;
  if (offer.intent === "activate") {
    if (
      !offer.fromUpdateRow &&
      (offer.blockingSessionCount === null || offer.blockingSessionCount === 0)
    ) {
      return `${target} is installed on ${hostName} and waiting. Restarting the host now finishes the update. Defer to restart later.`;
    }
    return `${target} is installed on ${hostName} and waiting. Restarting now ends ${describeBlockingWork(offer.blockingSessionCount)} and finishes the update. Defer to restart later.`;
  }
  const idleSubject = offer.fromUpdateRow ? hostName : "the host";
  return `${target} is waiting for work to finish on ${hostName}. Continuing now ends ${describeBlockingWork(offer.blockingSessionCount)} and carries the update on. Defer to let it continue on its own once ${idleSubject} is idle.`;
}

export function boundDispatchForceLabel(
  offer: BoundDispatchConfirmation,
): string {
  if (offer.intent === "continue") return "Force update";
  return offer.fromUpdateRow ? "Restart" : "Restart host";
}

export function boundDispatchTitle(offer: BoundDispatchOffer): string {
  return offer.intent === "activate"
    ? "Restart to finish the update"
    : "Finish the update now";
}

export function forceUpdateMessage(
  hostName: string,
  stagedVersion: string,
  blockingSessionCount: number | null,
): string {
  return `v${stagedVersion} is downloaded and waiting. Installing it now ends ${describeBlockingWork(blockingSessionCount)} on ${hostName} and restarts the host. Defer to keep it waiting; it installs on the next update once the host is idle, or select Update now again then.`;
}

function describeBlockingWork(blockingSessionCount: number | null): string {
  if (blockingSessionCount === null || blockingSessionCount === 0) {
    return "the work in progress";
  }
  if (blockingSessionCount === 1) return "1 session";
  return `${String(blockingSessionCount)} sessions`;
}
