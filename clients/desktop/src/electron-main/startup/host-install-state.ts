import { log } from "../app/logger";
import type { HostControllerStatus } from "../host/host-controller-types";

export interface HostInstallStateSurface {
  getStatus(): Promise<HostControllerStatus>;
}

export interface HostBootstrapSurface {
  bootstrap(options: {
    readonly hostInstalled: () => Promise<boolean>;
  }): Promise<void>;
}

/**
 * "unavailable" can mean either a fresh machine or a missing service.
 * Startup checks the install record because the lifecycle must not
 * consult the service controller directly.
 *
 * A rejected status read must still let bootstrap wait for readiness.
 * A slower launch is preferable to missing HOST_NOT_READY on an
 * installed host. The record reader treats read, parse and shape errors
 * as a missing record, so those skip the wait. In either case the PID
 * watcher can still detect a host that starts late.
 */
export async function readHostInstalledForBootstrap(
  hostController: HostInstallStateSurface,
): Promise<boolean> {
  try {
    const status = await hostController.getStatus();
    return status.installedVersion !== null;
  } catch (err) {
    log.warn("[host] install-state read failed - keeping the readiness wait", {
      err,
    });
    return true;
  }
}

/**
 * Supply the install check for the fallback readiness wait. Discovering a
 * reachable host and publishing its endpoint need only its running metadata.
 * Startup test hooks replace runDeferredBackground. Keep the lazy check
 * here so tests cover its wiring and catch unnecessary waits on a
 * fresh machine.
 */
export async function bootstrapHostWithInstallState(
  host: HostBootstrapSurface,
  hostController: HostInstallStateSurface,
): Promise<void> {
  return host.bootstrap({
    hostInstalled: () => readHostInstalledForBootstrap(hostController),
  });
}
