import { ipcRenderer } from "electron";
import { rejectDesktopStateFault } from "../ipc-contracts/desktop-state-fault";

export function invokeDesktopState<T>(
  channel: string,
  ...args: unknown[]
): Promise<T> {
  return ipcRenderer
    .invoke(channel, ...args)
    .then(rejectDesktopStateFault) as Promise<T>;
}
