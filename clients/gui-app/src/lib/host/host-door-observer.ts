import { useHostCredentialStatusStore } from "@/stores/host/host-credential-status-store";
import {
  HOST_RESTARTING_FATAL_CODE,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import {
  personalRecoveryRefusal,
  HOST_DOOR_STATE_POLICY,
  doorStateRefusesForGood,
  hostDoorStateOfRefusal,
  type DoorAdmissionRelease,
  type HostDoorObserver,
  type HostDoorStateKind,
  type StreamDoorObserver,
} from "@traycer-clients/shared/host-transport/host-door-state";
import {
  processReleasedHosts,
  type HostInstance,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import { isUsableHostToken } from "@traycer-clients/shared/auth/host-token-store";
import {
  clearHostDoorState,
  clearHostDoorStateOfKind,
  hostDoorStateFor,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";

/**
 * Count admissions per process instance across all transports. Suppress
 * host and token refusals while the current instance has a working
 * connection. A late release affects only the instance that admitted it.
 */
const admittedNow = new WeakMap<HostInstance, number>();

function hostAdmittedNow(hostId: string): boolean {
  return (
    (admittedNow.get(processReleasedHosts.currentInstance(hostId)) ?? 0) > 0
  );
}

const admittedClearListeners = new Set<(hostId: string) => void>();

const admissionListeners = new Map<string, Set<() => void>>();

/** A new admission can arrive while the host's lease stays ready throughout. */
export function subscribeHostAdmission(
  hostId: string,
  listener: () => void,
): () => void {
  const listeners = admissionListeners.get(hostId) ?? new Set<() => void>();
  listeners.add(listener);
  admissionListeners.set(hostId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) admissionListeners.delete(hostId);
  };
}

/**
 * Calls `listener` with a host id after an admitted open of that host removed
 * a door state that refuses for good (it blocks and offers no Retry), while
 * the host still has no door state when the call runs. A sign-out's clear, a
 * renewal's, a backoff state's and a state the open leaves standing never
 * call it.
 */
export function subscribeDoorStateClearedByAdmission(
  listener: (hostId: string) => void,
): () => void {
  admittedClearListeners.add(listener);
  return () => {
    admittedClearListeners.delete(listener);
  };
}

function admit(instance: HostInstance): DoorAdmissionRelease {
  admittedNow.set(instance, (admittedNow.get(instance) ?? 0) + 1);
  const hostId = instance.hostId;
  const listeners = admissionListeners.get(hostId);
  if (listeners !== undefined) {
    const waiting = [...listeners];
    queueMicrotask(() => {
      if (
        !processReleasedHosts.isCurrent(instance) ||
        hostDoorStateFor(hostId) !== null
      )
        return;
      for (const notify of waiting) if (listeners.has(notify)) notify();
    });
  }
  // An open on the held token says nothing about authn: a state only a renewal clears stays.
  const state = hostDoorStateFor(hostId);
  if (
    state !== null &&
    HOST_DOOR_STATE_POLICY[state.kind].clears !== "renewal-succeeded"
  ) {
    clearHostDoorState(hostId);
    if (doorStateRefusesForGood(state.kind)) {
      // After the transport's admission returns: a listener may send on this
      // host. A refusal noted since then is the host's state again, and the
      // admission that clears it next tells the listeners.
      queueMicrotask(() => {
        if (hostDoorStateFor(hostId) !== null) return;
        for (const listener of admittedClearListeners) listener(hostId);
      });
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (admittedNow.get(instance) ?? 0) - 1;
    if (left > 0) admittedNow.set(instance, left);
    else admittedNow.delete(instance);
  };
}

function noteRefusal(hostId: string, details: FatalErrorDetails): void {
  if (hostAdmittedNow(hostId)) return;
  if (
    details.code === HOST_RESTARTING_FATAL_CODE &&
    details.restartIntent === undefined &&
    details.doorReason === undefined
  ) {
    clearHostDoorStateOfKind(hostId, "local-record-stalled");
    return;
  }
  const kind = hostDoorStateOfRefusal(details);
  const current = hostDoorStateFor(hostId);
  if (
    kind === "local-record-stalled" &&
    current !== null &&
    (HOST_DOOR_STATE_POLICY[current.kind].clears === "renewal-succeeded" ||
      current.kind === "access-check-delayed")
  )
    return;
  if (kind === null) return;
  if (kind === "nobody-signed-in")
    transportEvidenceRelay.reportNobodySignedIn(hostId);
  noteHostDoorState({
    hostId,
    kind,
    detail: {
      code: details.code,
      doorReason: details.doorReason ?? null,
    },
  });
}

/**
 * The relay names no instance, so credit admission to the current one.
 * A relay's own session kill never counts as a host refusal here.
 */
export function appHostDoorObserver(hostId: string): HostDoorObserver {
  return {
    refused: (details) => {
      noteRefusal(hostId, details);
    },
    admitted: () => admit(processReleasedHosts.currentInstance(hostId)),
  };
}

/** {@link appHostDoorObserver} for a transport that names the host instance each answer came from. */
export const appStreamDoorObserver: StreamDoorObserver = {
  refused: (details, instance) => {
    if (!processReleasedHosts.isCurrent(instance)) return;
    if (personalRecoveryRefusal(details)) {
      useHostCredentialStatusStore.setState({
        stopped:
          details.recovery?.reason === "registration_superseded"
            ? instance
            : null,
      });
      return;
    }
    noteRefusal(instance.hostId, details);
  },
  admitted: (instance) => {
    if (useHostCredentialStatusStore.getState().stopped === instance)
      useHostCredentialStatusStore.setState({ stopped: null });
    return admit(instance);
  },
};

export function localHostDoorObserver(hostId: string): HostDoorObserver {
  const instance = processReleasedHosts.currentInstance(hostId);
  return {
    refused: (details) => appStreamDoorObserver.refused(details, instance),
    admitted: () => appStreamDoorObserver.admitted(instance),
  };
}

/** `HostTokenStateSink`: dropped while the host has a connection of this app admitted. */
export function noteHostTokenRefusal(
  hostId: string,
  kind: HostDoorStateKind,
): void {
  if (hostAdmittedNow(hostId)) return;
  noteHostDoorState({ hostId, kind, detail: null });
}

/**
 * A pass newly stored for a computer answers the states a failed mint raised.
 * An admission clears them too, but a sleeping computer admits nothing, and
 * its own state has to show.
 */
export function clearDoorStatesOnNewHostToken(
  tokens: Pick<HostTokenSource, "current" | "subscribe">,
): () => void {
  return tokens.subscribe(({ userId, hostId }) => {
    const held = tokens.current(userId, hostId);
    if (held === null || !isUsableHostToken(held, Date.now())) return;
    clearHostDoorStateOfKind(hostId, "token-unavailable");
    clearHostDoorStateOfKind(hostId, "token-expired");
  });
}

export function noteHostTokenRenewal(hostId: string, delayed: boolean): void {
  if (!delayed) {
    clearHostDoorStateOfKind(hostId, "access-check-delayed");
    return;
  }
  // Nobody can keep working on a host under a state that blocks: it stays.
  const state = hostDoorStateFor(hostId);
  if (state !== null && HOST_DOOR_STATE_POLICY[state.kind].blocks) return;
  noteHostDoorState({ hostId, kind: "access-check-delayed", detail: null });
}
