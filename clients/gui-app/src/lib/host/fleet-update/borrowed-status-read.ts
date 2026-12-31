import { tryAcquireReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  fleetFreshUntilMs,
  fleetPollDelayMs,
} from "@/lib/host/fleet-update/fleet-poll-policy";
import { runWithFleetReadSlot } from "@/lib/host/fleet-update/fleet-read-gate";
import {
  projectFleetUpdateView,
  type FleetUpdateObservation,
  type FleetUpdateWireObservation,
} from "@/lib/host/fleet-update/fleet-update-view";

/**
 * Reads `host.status` for a remote row over a session that ALREADY EXISTS, or
 * declines.
 *
 * This is the whole "other remote row" leg, and its contract is
 * negative as much as positive: it may improve a badge, and it may never cause
 * a connection. The borrow enforces that structurally
 * ({@link tryAcquireReadyRemoteSession} has no session factory to call), so
 * this module's job is only to avoid re-introducing a dial by some other route
 * — which is why it takes no `HostClient`. A `HostClient` for an unconnected
 * host is precisely the thing that would build a transport.
 *
 * `null` means "declined, nothing observed": no borrowable session, or the read
 * failed. Both project `unknown`, never failure — a host we could not reach is
 * a host we know nothing about, not a host with a broken update.
 */
export async function readUpdateStatusOverBorrowedSession(input: {
  readonly hostId: string;
  /**
   * Read the clock after both the slot wait and the round trip. A call-time
   * stamp can leave active hosts (2s polls) stale on arrival if queued
   * behind several rounds of reads.
   */
  readonly now: () => number;
  readonly abortSignal: AbortSignal | null;
}): Promise<FleetUpdateObservation | null> {
  const borrowed = tryAcquireReadyRemoteSession<HostRpcRegistry>(input.hostId);
  if (borrowed === null) {
    // Without a live owner, leave the row to the registry.
    return null;
  }
  try {
    // The BORROW is taken first and the gate is entered second, so a host with
    // no ready session declines immediately instead of queueing behind four
    // real round trips to discover it has nothing to send. Holding a borrow
    // while queued is safe by the borrow's own contract — it cannot create a
    // session and cannot prolong one — and `release()` below is balanced on
    // every path including the wait.
    const status = await runWithFleetReadSlot(() =>
      borrowed.sendUnary("host.status", {}, input.abortSignal, undefined),
    );
    return observationFromStatus({
      hostId: input.hostId,
      status,
      nowMs: input.now(),
      // A borrowed read is one `host.status` round trip and nothing more;
      // this leg never asks for installation info, so it has no park to
      // derive. `null` is "not observed" here, exactly as it is on the wire.
      legacyFacts: null,
    });
  } catch {
    // The owner can release the session mid-read. Treat that like a timeout.
    return null;
  } finally {
    // Release even on abort. This is idempotent and schedules no work.
    borrowed.release();
  }
}

/**
 * Stamps a raw `host.status` response into an observation.
 *
 * Exported because the LOCAL and SELECTED legs read `host.status` through the
 * ordinary host-client query rather than a borrow, and all three legs must
 * produce the same shape — otherwise the three surfaces would be projecting
 * from three subtly different records and the "one derivation" property the
 * view module exists for would be lost at the source instead of at the sink.
 *
 * The freshness deadline is computed from the cadence the resulting view earns,
 * so a host that is actively updating gets a tight deadline (its data goes
 * stale fast because it is expected to change fast) and an idle one a loose
 * one. Computing it from a fixed constant instead would either flicker the
 * active case or let the idle case present minute-old data as current.
 */
export function observationFromStatus(input: {
  readonly hostId: string;
  readonly status: ResponseOfMethod<HostRpcRegistry, "host.status">;
  readonly nowMs: number;
  readonly source?: FleetUpdateWireObservation["source"];
  /**
   * Record-derived park facts, or `null` when this leg had no installation
   * read beside the status. Explicit rather than defaulted so a new caller
   * has to SAY it did not look — the Overview is the one leg that does.
   */
  readonly legacyFacts: FleetUpdateWireObservation["legacyFacts"];
}): FleetUpdateWireObservation {
  const provisional: FleetUpdateWireObservation = {
    hostId: input.hostId,
    source: input.source ?? "borrowed",
    observedAtMs: input.nowMs,
    // Use a fresh placeholder to derive the poll interval from the view.
    // Always replace it with a finite deadline before returning or cached
    // activity can block restarts indefinitely.
    freshUntilMs: Number.POSITIVE_INFINITY,
    operation: input.status.updateOperation,
    // Off the SAME response as `operation` above, which is the only way this
    // field is worth anything — see its declaration.
    runningVersion: input.status.hostVersion,
    transaction: input.status.updateTransaction,
    coarseProgress: input.status.updateProgress,
    legacyFacts: input.legacyFacts,
  };
  const view = projectFleetUpdateView({
    observation: provisional,
    nowMs: input.nowMs,
    // Connection state only distinguishes restarting from reconnecting.
    // Both use the same fast poll interval.
    connected: true,
  });
  return {
    ...provisional,
    freshUntilMs: fleetFreshUntilMs(input.nowMs, fleetPollDelayMs(view)),
  };
}
