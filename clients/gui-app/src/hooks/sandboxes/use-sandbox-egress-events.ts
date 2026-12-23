import { useEffect, useRef, useState } from "react";
import {
  SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS,
  sandboxEgressSubscribeServerFrameSchemaV11,
  type SandboxEgressEvent,
  type SandboxPolicyTarget,
} from "@traycer/protocol/host/sandbox-egress";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useRetryOnHostUpdate } from "@/hooks/host/use-retry-on-host-update";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";

export type SandboxPolicyObservation = SandboxPolicyTarget & {
  readonly isFresh: () => boolean;
  readonly remainingMs: () => number;
};

function sameTarget(a: SandboxPolicyTarget, b: SandboxPolicyTarget): boolean {
  return (
    a.policyRevision === b.policyRevision &&
    a.bindingGeneration === b.bindingGeneration &&
    a.sharingGeneration === b.sharingGeneration &&
    a.registrationGen === b.registrationGen
  );
}

const NO_EVENTS: readonly SandboxEgressEvent[] = [];

/**
 * `events` as they stand after `incoming`: appended, a replayed id dropped,
 * and the oldest dropped past the snapshot cap, so a long-lived card holds no
 * more than a fresh one would be sent.
 */
export function appendSandboxEgressEvent(
  events: readonly SandboxEgressEvent[],
  incoming: SandboxEgressEvent,
): readonly SandboxEgressEvent[] {
  if (events.some((event) => event.id === incoming.id)) return events;
  const next = [...events, incoming];
  return next.length > SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS
    ? next.slice(next.length - SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS)
    : next;
}

interface HeldEvents {
  /** The host the events belong to, so one host's are never shown as another's. */
  readonly hostId: string;
  readonly events: readonly SandboxEgressEvent[];
}

/**
 * The typed egress events of one sandbox host
 * (`host.sandbox.egress.subscribe@1.0`), oldest first: refusals, teardowns,
 * held connections and unsupported modes, as its forwarder and the gateway
 * raise them.
 *
 * `hostId` is `null` while the sandbox is not awake: nothing is brokered then
 * and the stream has nothing to say, and a card on screen must not be the
 * reason a connection is held to a sleeping sandbox. A host that does not
 * serve the stream (one from before it, or any host that is not a sandbox)
 * yields no events.
 */
export function useSandboxEgressEvents(hostId: string | null): {
  readonly events: readonly SandboxEgressEvent[];
  readonly applied: SandboxPolicyObservation | null;
} {
  const runner = useRunnerHostOrNull();
  const binding = useSurfaceHostStreamBinding(hostId);
  // Only a client proven to be this host's: the binding is the ambient one
  // while `hostId` is null, and that is some other machine.
  const client =
    hostId !== null && binding !== null && binding.hostId === hostId
      ? binding.wsStreamClient
      : null;
  const support = useStreamMethodSupportFor(
    client,
    "host.sandbox.egress.subscribe",
  );
  const [held, setHeld] = useState<HeldEvents | null>(null);
  const [policy, setPolicy] = useState<{
    hostId: string;
    client: typeof client;
    applied: SandboxPolicyObservation;
  } | null>(null);
  const stoppedRef = useRef(false);
  const hostUpdateRetries = useRetryOnHostUpdate(
    hostId,
    () => stoppedRef.current,
  );
  useEffect(() => {
    void hostUpdateRetries;
    stoppedRef.current = false;
    if (client === null || hostId === null || support === "unsupported") {
      return undefined;
    }
    let active = true;
    let snapshot = false;
    let receiving = true;
    const session = client.subscribe("host.sandbox.egress.subscribe", {});
    let expiry: number | undefined;
    let sequence = 0;
    let epoch = 0;
    let current: SandboxPolicyObservation | null = null;
    let suspended = document.visibilityState === "hidden";
    let systemSuspended = false;
    let pending: { check: number; wall: number; monotonic: number } | null =
      null;
    function retire() {
      epoch = epoch + 1;
      current = null;
      pending = null;
      window.clearTimeout(expiry);
      setPolicy(null);
    }
    function checkPolicy(hint: SandboxPolicyTarget | null) {
      // Keep the previous deadline while verifying a renewal of the same
      // tuple. A hint itself never extends the observation.
      if (!hint || !current?.isFresh() || !sameTarget(current, hint)) retire();
      const version = session.getNegotiatedSchemaVersion();
      if (
        !active ||
        suspended ||
        systemSuspended ||
        !receiving ||
        !snapshot ||
        version?.major !== 1 ||
        version.minor !== 1
      )
        return;
      sequence = sequence + 1;
      pending = {
        check: sequence,
        wall: Date.now(),
        monotonic: performance.now(),
      };
      session.sendClientFrame(
        {
          kind: "policyCheck",
          check: sequence,
          hasBinaryPayload: false,
        },
        null,
      );
    }
    function suspend() {
      suspended = true;
      retire();
    }
    function resume() {
      if (document.visibilityState === "hidden") return;
      suspended = false;
      checkPolicy(null);
    }
    function visibility() {
      if (document.visibilityState === "hidden") suspend();
      else resume();
    }
    // The OS can suspend a visible renderer without a DOM lifecycle edge.
    const sleeping = runner?.onSystemSuspended((cause) => {
      if (!active || cause === "interrupted") return;
      systemSuspended = true;
      retire();
    });
    const waking = runner?.onSystemResumed(({ screenLocked }) => {
      if (!active) return;
      systemSuspended = screenLocked;
      checkPolicy(null);
    });
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("freeze", suspend);
    document.addEventListener("resume", resume);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", resume);
    session.onServerFrame((envelope) => {
      if (!active) return;
      const parsed =
        sandboxEgressSubscribeServerFrameSchemaV11.safeParse(envelope);
      if (!parsed.success) {
        retire();
        return;
      }
      const frame = parsed.data;
      if (frame.kind === "policy") {
        if (frame.check === undefined) {
          if (frame.applied) checkPolicy(frame.applied);
          else retire();
          return;
        }
        const sent = pending;
        if (!sent || frame.check !== sent.check) return;
        pending = null;
        const { applied, remainingMs } = frame;
        if (!applied || !remainingMs) {
          retire();
          return;
        }
        // Charge the entire round trip to the host's remaining lifetime.
        // Wall time covers suspension on platforms where performance.now pauses.
        const left = () => {
          const wall = Date.now() - sent.wall;
          const elapsed = performance.now() - sent.monotonic;
          if (wall < 0 || elapsed < 0) return 0;
          return remainingMs - Math.max(wall, elapsed);
        };
        if (current && !sameTarget(current, applied)) retire();
        const accepted = epoch;
        const isFresh = () =>
          active &&
          receiving &&
          !suspended &&
          !systemSuspended &&
          epoch === accepted &&
          document.visibilityState !== "hidden" &&
          left() > 0;
        if (!isFresh()) {
          retire();
          return;
        }
        current = { ...applied, isFresh, remainingMs: left };
        setPolicy({ hostId, client, applied: current });
        window.clearTimeout(expiry);
        expiry = window.setTimeout(
          () => {
            current = null;
            setPolicy(null);
          },
          Math.max(0, left()),
        );
        return;
      }
      if (frame.kind === "snapshot") {
        if (receiving) snapshot = true;
        retire();
        setHeld({ hostId, events: frame.events });
        return;
      }
      if (frame.kind === "event") {
        setHeld((current) => ({
          hostId,
          events: appendSandboxEgressEvent(
            current !== null && current.hostId === hostId
              ? current.events
              : NO_EVENTS,
            frame.event,
          ),
        }));
      }
    });
    session.onStatusChange((status, _reason, _cause, continuity) => {
      if (!active) return;
      stoppedRef.current = status === "closed";
      receiving = status === "open";
      if (!receiving) {
        // A continued subscription receives no second snapshot. Preserve
        // only the framing boundary, never the previous policy.
        if (continuity !== "held") snapshot = false;
        retire();
      } else if (continuity === "continued") {
        // The visibility or wake edge may have preceded relay recovery.
        checkPolicy(null);
      }
    });
    return () => {
      active = false;
      sleeping?.dispose();
      waking?.dispose();
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("freeze", suspend);
      document.removeEventListener("resume", resume);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
      retire();
      session.close();
    };
  }, [client, hostId, support, hostUpdateRetries, runner]);
  return {
    events: held !== null && held.hostId === hostId ? held.events : NO_EVENTS,
    applied:
      policy &&
      policy.hostId === hostId &&
      policy.client === client &&
      policy.applied.isFresh() &&
      support !== "unsupported"
        ? policy.applied
        : null,
  };
}
