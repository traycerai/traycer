import type {
  SelectionAuthorityClient,
  SelectionChange,
  SelectionChangeCause,
  SelectionRevisioned,
  ServingPeer,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type {
  SelectionEvidenceKernel,
  SelectionKernelSnapshot,
} from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { appLogger } from "@/lib/logger";
import { notifyEffectiveHostChanged } from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

export interface SelectionAuthorityBridge {
  dispose(): void;
}

export interface SelectionAuthorityBridgeOptions {
  readonly client: SelectionAuthorityClient;
  readonly kernel: SelectionEvidenceKernel;
}

export function mountSelectionAuthorityBridge({
  client,
  kernel,
}: SelectionAuthorityBridgeOptions): SelectionAuthorityBridge {
  let pending: SelectionRevisioned<SelectionChange> | null = null;
  let lastRevision = -1;

  // Only the raw event has the cause. It can arrive before or after the
  // kernel applies the same revision, so wait until the store is current.
  const flushAnalytics = (appliedRevision: number): void => {
    if (pending === null || pending.revision > appliedRevision) return;
    const { change } = pending;
    pending = null;
    if (change.previousEffectiveHostId === change.effectiveHostId) return;
    appLogger.debug("[selection-bridge] effective host changed", {
      cause: change.cause,
      from: change.previousEffectiveHostId,
      to: change.effectiveHostId,
      targetHostId: change.targetHostId,
    });
    trackEffectiveMove(change.cause);
  };

  const apply = (snapshot: SelectionKernelSnapshot): void => {
    // Attach can change the serving computer without a selection event.
    const previous = servingComputerIdOf(
      useSelectionAuthorityStore.getState().servingPeer,
    );
    const next = servingComputerIdOf(snapshot.servingPeer);
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      ...snapshot,
      settledAttachment: kernel.settledAttachment,
    });
    if (previous !== next) notifyEffectiveHostChanged(previous, next);
    flushAnalytics(snapshot.selectionRevision);
  };

  const snapshots = kernel.onChange(apply);
  const changes = client.onSelectionChanged((event) => {
    if (event.revision <= lastRevision) return;
    lastRevision = event.revision;
    pending = event;
    flushAnalytics(kernel.snapshot().selectionRevision);
  });
  apply(kernel.snapshot());

  return {
    dispose: () => {
      snapshots.dispose();
      changes.dispose();
      useSelectionAuthorityStore.getState().reset();
    },
  };
}

function servingComputerIdOf(peer: ServingPeer | null): string | null {
  return peer?.kind === "computer" ? peer.hostId : null;
}

function trackEffectiveMove(cause: SelectionChangeCause): void {
  if (cause === "failover") {
    Analytics.getInstance().track(AnalyticsEvent.HostFailover, null);
    return;
  }
  if (cause === "recovery") {
    Analytics.getInstance().track(AnalyticsEvent.HostRecovered, null);
  }
}
