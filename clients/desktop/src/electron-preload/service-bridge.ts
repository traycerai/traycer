import { invokeRunnerHost } from "./runner-host-invoke";
import { RunnerHostInvoke } from "../ipc-contracts/ipc-channels";

export interface ServiceBridgeSurface {
  install(): Promise<void>;
  uninstall(purge: boolean): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  upgrade(): Promise<void>;
  /** Linux-only. Calls `loginctl enable-linger $USER`. */
  enableLinger(): Promise<void>;
  /** Read the last `maxLines` lines of the host's log file. */
  getLogTail(maxLines: number): Promise<string | null>;
}

export function buildServiceBridge(): ServiceBridgeSurface {
  return {
    install: () =>
      invokeRunnerHost(RunnerHostInvoke.serviceInstall) as Promise<void>,
    uninstall: (purge) =>
      invokeRunnerHost(RunnerHostInvoke.serviceUninstall, {
        purge,
      }) as Promise<void>,
    start: () =>
      invokeRunnerHost(RunnerHostInvoke.serviceStart) as Promise<void>,
    stop: () => invokeRunnerHost(RunnerHostInvoke.serviceStop) as Promise<void>,
    restart: () =>
      invokeRunnerHost(RunnerHostInvoke.serviceRestart) as Promise<void>,
    upgrade: () =>
      invokeRunnerHost(RunnerHostInvoke.serviceUpgrade) as Promise<void>,
    enableLinger: () =>
      invokeRunnerHost(RunnerHostInvoke.serviceEnableLinger) as Promise<void>,
    getLogTail: (maxLines) =>
      invokeRunnerHost(RunnerHostInvoke.serviceGetLogTail, {
        maxLines,
      }) as Promise<string | null>,
  };
}
