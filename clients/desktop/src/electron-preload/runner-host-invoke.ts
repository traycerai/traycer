import { ipcRenderer } from "electron";
import { loggableIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  rejectRunnerHostFault,
  runnerHostError,
} from "../ipc-contracts/runner-host-fault";

export function invokeRunnerHost<T>(
  channel: string,
  ...args: unknown[]
): Promise<T> {
  return ipcRenderer
    .invoke(channel, ...args)
    .then(rejectRunnerHostFault, (error: unknown) => {
      throw runnerHostError(loggableIpcError(error));
    }) as Promise<T>;
}
