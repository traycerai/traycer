import { ipcRenderer } from "electron";
import type {
  DesktopStateChange,
  DesktopStateClearRequest,
  DesktopStateClearResult,
  DesktopStateMarkSeenRequest,
  DesktopStateOpenRequest,
  DesktopStateRemoveItemRequest,
  DesktopStateRemoveResult,
  DesktopStateSaveConfirmedRequest,
  DesktopStateSaveConfirmedResult,
  DesktopStateSetClearTimeRequest,
  DesktopStateSetItemRequest,
  DesktopStateSetPinsRequest,
  DesktopStateSnapshot,
  DesktopStateWriteResult,
} from "../ipc-contracts/desktop-state-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable, type Listener } from "./subscribe";

/** `window.runnerHost.desktopState`: the contract in `desktop-state-types.ts`. */
export interface DesktopStateBridge {
  open(request: DesktopStateOpenRequest): Promise<DesktopStateSnapshot>;
  setItem(
    request: DesktopStateSetItemRequest,
  ): Promise<DesktopStateWriteResult>;
  removeItem(
    request: DesktopStateRemoveItemRequest,
  ): Promise<DesktopStateRemoveResult>;
  saveConfirmed(
    request: DesktopStateSaveConfirmedRequest,
  ): Promise<DesktopStateSaveConfirmedResult>;
  setPins(
    request: DesktopStateSetPinsRequest,
  ): Promise<DesktopStateWriteResult>;
  setClearTime(
    request: DesktopStateSetClearTimeRequest,
  ): Promise<DesktopStateWriteResult>;
  markSeen(
    request: DesktopStateMarkSeenRequest,
  ): Promise<DesktopStateWriteResult>;
  clear(request: DesktopStateClearRequest): Promise<DesktopStateClearResult>;
  onChange(handler: Listener<DesktopStateChange>): Disposable;
}

export function buildDesktopStateBridge(): DesktopStateBridge {
  return {
    open: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateOpen,
        request,
      ) as Promise<DesktopStateSnapshot>,
    setItem: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateSetItem,
        request,
      ) as Promise<DesktopStateWriteResult>,
    removeItem: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateRemoveItem,
        request,
      ) as Promise<DesktopStateRemoveResult>,
    saveConfirmed: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateSaveConfirmed,
        request,
      ) as Promise<DesktopStateSaveConfirmedResult>,
    setPins: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateSetPins,
        request,
      ) as Promise<DesktopStateWriteResult>,
    setClearTime: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateSetClearTime,
        request,
      ) as Promise<DesktopStateWriteResult>,
    markSeen: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateMarkSeen,
        request,
      ) as Promise<DesktopStateWriteResult>,
    clear: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateClear,
        request,
      ) as Promise<DesktopStateClearResult>,
    onChange: (handler) =>
      subscribe<DesktopStateChange>(
        RunnerHostEvent.desktopStateChange,
        handler,
      ),
  };
}
