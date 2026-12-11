import { ipcRenderer } from "electron";
import {
  rejectRunnerHostFault,
  rejectRunnerHostTransport,
} from "../ipc-contracts/runner-host-fault";

export function invokeRunnerHost<T>(
  channel: string,
  ...args: unknown[]
): Promise<T> {
  return ipcRenderer
    .invoke(channel, ...args)
    .then(rejectRunnerHostFault, rejectRunnerHostTransport) as Promise<T>;
}
