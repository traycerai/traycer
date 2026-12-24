import { AsyncLocalStorage } from "node:async_hooks";
import type { Environment } from "../runner/environment";
import {
  isValidLocalHostWebsocketUrl,
  readHostPidMetadataEvidence,
  samePublishedHostProcess,
  type HostPidMetadata,
} from "../host/pid-metadata";
import {
  getPublishedProcessIdentityVerdict,
  type PublishedProcessIdentityVerdict,
} from "../store/process-identity";
import { withStopTargetGuard } from "./stop-target";

export const GUARDED_HOST_STOP_CAPABILITY = "hostUpdateDispatchesGuarded";

interface GuardedHostStop {
  readonly host: HostPidMetadata;
  readonly refuse: () => Error;
  answered: boolean;
  authorized: boolean;
  announce: (() => Promise<void>) | null;
  readonly authorize: () => Promise<void>;
}

const scope = new AsyncLocalStorage<GuardedHostStop>();

export function guardedHostStop(): GuardedHostStop | undefined {
  return scope.getStore();
}

export function withGuardedHostStop<T>(
  environment: Environment,
  host: HostPidMetadata,
  refuse: () => Error,
  beforeStop: () => Promise<void>,
  force: boolean,
  run: () => Promise<T>,
): Promise<T> {
  const verify = async (allowAbsent: boolean): Promise<void> => {
    if (host.processStartIdentity === null) throw refuse();
    let identity: PublishedProcessIdentityVerdict;
    try {
      identity = await getPublishedProcessIdentityVerdict(
        host.pid,
        host.processStartIdentity,
      );
    } catch {
      throw refuse();
    }
    if (
      identity !== "current" &&
      !(allowAbsent && (identity === "dead" || identity === "mismatch"))
    ) {
      throw refuse();
    }
    // The OS probe can await a subprocess. A replacement can publish while
    // the addressed PID is still alive, so the final observation is the slot.
    const current = await readHostPidMetadataEvidence(environment);
    if (allowAbsent && current.kind === "absent") return;
    if (
      current.kind !== "read" ||
      !samePublishedHostProcess(host, current.metadata)
    ) {
      throw refuse();
    }
  };
  const gate: GuardedHostStop = {
    host,
    refuse,
    answered: false,
    authorized: false,
    announce: null,
    authorize: async () => {
      if (gate.authorized) return;
      if (!gate.answered) throw refuse();
      await verify(false);
      await beforeStop();
      await gate.announce?.();
      await verify(false);
      gate.authorized = true;
    },
  };
  return scope.run(gate, () =>
    withStopTargetGuard(
      // A read-only service-manager call cannot explain missing metadata.
      (progress) =>
        verify(
          gate.authorized &&
            (progress === "signalled" || progress === "stop-ran"),
        ),
      async () => {
        if (!isValidLocalHostWebsocketUrl(host.websocketUrl)) throw refuse();
        if (force) {
          await verify(false);
          try {
            const { requireHostRpcCapabilityAtEndpoint } =
              await import("../internal/host-rpc");
            await requireHostRpcCapabilityAtEndpoint(
              { hostId: host.hostId, websocketUrl: host.websocketUrl },
              GUARDED_HOST_STOP_CAPABILITY,
            );
          } catch {
            throw refuse();
          }
          gate.answered = true;
          await gate.authorize();
        }
        const result = await run();
        if (!gate.authorized) throw refuse();
        return result;
      },
    ),
  );
}
