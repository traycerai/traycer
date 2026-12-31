import type { IpcHostController } from "../ipc/runner-ipc-bridge";
import {
  HOST_NOT_SERVICE_RUN_MESSAGE,
  HOST_REMOVED_BY_USER_MESSAGE,
  isServiceTaskNotOwnedMessage,
} from "../host/host-controller-types";

export class HostRecoveryDeferredError extends Error {
  constructor() {
    super("Host recovery deferred while another Traycer process owns the lock");
  }
}

/**
 * The recovery's restart was refused because the running host is a person's
 * `traycer host start` in a terminal (`E_HOST_NOT_SERVICE_RUN`): present, and
 * not this app's. Nothing was touched, and nothing this app does will change
 * that until the terminal run ends, so the monitor stops asking.
 */
export class HostRecoveryNotServiceRunError extends Error {
  constructor() {
    super("Host recovery refused: a host started in a terminal is running");
  }
}

/**
 * The recovery was refused because the host's Scheduled Task is not this
 * account's - another Windows user's, or one whose owner could not be
 * confirmed (`E_SERVICE_TASK_NOT_OWNED`): nothing was touched, and nothing
 * this app does will make it this account's, so the monitor retires its
 * recovery for the session. A relaunch asks again.
 */
export class HostRecoveryTaskNotOwnedError extends Error {
  constructor() {
    super("Host recovery refused: the host's task is not this account's");
  }
}

// Keep recovery classification testable without booting Electron. User removal
// returns cleanly, whereas an unowned Scheduled Task must throw
// `HostRecoveryTaskNotOwnedError` so the monitor retires for the session
// instead of reading a return as recovery success and spawning a refused CLI
// every tick. Lock contention (`E_CLI_LOCK_BUSY`) throws
// `HostRecoveryDeferredError` to keep monitor retry ownership after snapshot
// demotion without logging a failed restart.
export async function respawnIfDown(
  hostController: IpcHostController,
): Promise<void> {
  const outcome = await hostController.recoverIfDown();
  if (outcome.kind === "ok") {
    return;
  }
  // A caller cannot infer that an arbitrary in-flight mutation will reload
  // the lifecycle (register-service, for example, does not). Keep monitor
  // ownership until its own reload observes a reachable snapshot.
  if (outcome.kind === "suppressed") {
    throw new HostRecoveryDeferredError();
  }
  if (outcome.kind === "deferred") {
    if (outcome.message === HOST_REMOVED_BY_USER_MESSAGE) return;
    if (isServiceTaskNotOwnedMessage(outcome.message)) {
      throw new HostRecoveryTaskNotOwnedError();
    }
    if (outcome.message === HOST_NOT_SERVICE_RUN_MESSAGE) {
      throw new HostRecoveryNotServiceRunError();
    }
    throw new HostRecoveryDeferredError();
  }
  throw new Error(outcome.message);
}
