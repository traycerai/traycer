import type {
  HostLeaseSnapshot,
  HostLossReason,
  SelectionAuthorityClient,
  SelectionChange,
  SelectionRevisioned,
  ServingPeer,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type {
  SelectionEvidenceKernel,
  SelectionKernelSnapshot,
} from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import {
  Analytics,
  AnalyticsEvent,
  analyticsHostVersion,
} from "@/lib/analytics";
import { appLogger } from "@/lib/logger";
import { notifyEffectiveHostChanged } from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

export interface SelectionAuthorityBridge {
  dispose(): void;
}

export interface SelectionAuthorityBridgeOptions {
  readonly client: SelectionAuthorityClient;
  readonly kernel: SelectionEvidenceKernel;
  /** The version the host directory last knew for a host, for analytics. */
  readonly hostVersionOf: (hostId: string) => string | null;
}

export function mountSelectionAuthorityBridge({
  client,
  kernel,
  hostVersionOf,
}: SelectionAuthorityBridgeOptions): SelectionAuthorityBridge {
  let pending: SelectionRevisioned<SelectionChange> | null = null;
  let lastRevision = -1;
  // Hosts a failover moved away from that have not served again. The ids stay
  // here: analytics never gets one.
  const lostHostIds = new Set<string>();
  let lostUnderAccountId: string | null = null;
  // The version each host last served with. Once a host is down, the directory
  // may know no version, or the one an update is starting.
  const servedVersions = new Map<string, string>();
  let readyHostIds: ReadonlySet<string> = new Set();
  let notedLeases: readonly HostLeaseSnapshot[] | null = null;
  const noteServedVersion = (hostId: string): void => {
    const version = hostVersionOf(hostId);
    if (version !== null) servedVersions.set(hostId, version);
  };
  const noteServedVersions = ({
    leases,
    targetHostId,
  }: SelectionKernelSnapshot): void => {
    // A selection event comes before the leases of the same change, so the old
    // list can still call a host ready that has just gone down.
    if (leases === notedLeases) return;
    notedLeases = leases;
    const ready = new Set(
      leases.flatMap(({ hostId, status }) =>
        status === "ready" ? [hostId] : [],
      ),
    );
    // Also the hosts that were ready until now: the directory can learn of
    // another computer's update only after that computer is ready. This
    // computer's own row has the running version from the start. Later it can
    // have the next one, or an older one from the registry.
    for (const hostId of new Set([...readyHostIds, ...ready])) {
      if (hostId === targetHostId && readyHostIds.has(hostId)) continue;
      noteServedVersion(hostId);
    }
    readyHostIds = ready;
  };
  const lostVersionOf = (
    hostId: string | null,
    reason: HostLossReason,
    targetHostId: string | null,
  ): string | null => {
    if (hostId === null) return null;
    const isLocal = hostId === targetHostId;
    if (reason === "version_refused") {
      // The process that refused this app, not the one it replaced. While
      // another computer's row still has the version that served this app, the
      // directory doesn't know the new one yet. This computer is ready before
      // it refuses, so for it the two are the same.
      const version = hostVersionOf(hostId);
      return !isLocal && version === servedVersions.get(hostId)
        ? null
        : version;
    }
    // Lost in one step: the lease list that says so comes after this event.
    if (!isLocal && readyHostIds.has(hostId)) noteServedVersion(hostId);
    return servedVersions.get(hostId) ?? hostVersionOf(hostId);
  };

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
      loss: change.previousEffectiveLoss ?? null,
    });
    if (change.cause !== "failover") return;
    const lostHostId = change.previousEffectiveHostId;
    const reason = change.previousEffectiveLoss ?? "other";
    Analytics.getInstance().track(AnalyticsEvent.HostFailover, {
      reason,
      host_version: analyticsHostVersion(
        lostVersionOf(lostHostId, reason, change.targetHostId),
      ),
    });
    if (lostHostId !== null && reason !== "replaced") {
      lostHostIds.add(lostHostId);
    }
  };

  // Landing on a host is not proof that it answers: a host that can't start
  // is selected again at every try. Only its ready lease is.
  const trackRecovery = (snapshot: SelectionKernelSnapshot): void => {
    const hostId = snapshot.effectiveHostId;
    if (
      hostId === null ||
      !lostHostIds.has(hostId) ||
      !snapshot.leases.some(
        (lease) => lease.hostId === hostId && lease.status === "ready",
      )
    ) {
      return;
    }
    lostHostIds.delete(hostId);
    Analytics.getInstance().track(AnalyticsEvent.HostRecovered, {
      host_version: analyticsHostVersion(hostVersionOf(hostId)),
    });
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
    const accountId = snapshot.fleetMembership?.accountId ?? null;
    if (accountId !== null && accountId !== lostUnderAccountId) {
      lostUnderAccountId = accountId;
      lostHostIds.clear();
    }
    flushAnalytics(snapshot.selectionRevision);
    trackRecovery(snapshot);
    noteServedVersions(snapshot);
  };

  const snapshots = kernel.onChange(apply);
  const changes = client.onSelectionChanged((event) => {
    if (event.revision <= lastRevision) return;
    lastRevision = event.revision;
    pending = event;
    const snapshot = kernel.snapshot();
    flushAnalytics(snapshot.selectionRevision);
    trackRecovery(snapshot);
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
