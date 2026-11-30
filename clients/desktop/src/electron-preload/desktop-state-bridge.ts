import { ipcRenderer } from "electron";
import type {
  DesktopStateAdmission,
  DesktopStateChange,
  DesktopStateClearRequest,
  DesktopStateClearResult,
  DesktopStateFenceCredentialRequest,
  DesktopStateLoadAccountRequest,
  DesktopStateLoadAccountResult,
  DesktopStateMarkSeenRequest,
  DesktopStateOpenRequest,
  DesktopStateRemoveItemRequest,
  DesktopStateRemoveResult,
  DesktopStateRetireAccountRequest,
  DesktopStateRetireRemovedCredentialRequest,
  DesktopStateSaveConfirmedRequest,
  DesktopStateSaveConfirmedResult,
  DesktopStateSetClearTimeRequest,
  DesktopStateSetItemRequest,
  DesktopStateSetPinsRequest,
  DesktopStateSnapshot,
  DesktopStateWriteAdmission,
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
    request: DesktopStateSetItemRequest & DesktopStateWriteAdmission,
  ): Promise<DesktopStateWriteResult>;
  removeItem(
    request: DesktopStateRemoveItemRequest,
  ): Promise<DesktopStateRemoveResult>;
  saveConfirmed(
    request: DesktopStateSaveConfirmedRequest & DesktopStateWriteAdmission,
  ): Promise<DesktopStateSaveConfirmedResult>;
  setPins(
    request: DesktopStateSetPinsRequest & DesktopStateWriteAdmission,
  ): Promise<DesktopStateWriteResult>;
  setClearTime(
    request: DesktopStateSetClearTimeRequest & DesktopStateWriteAdmission,
  ): Promise<DesktopStateWriteResult>;
  markSeen(
    request: DesktopStateMarkSeenRequest & DesktopStateWriteAdmission,
  ): Promise<DesktopStateWriteResult>;
  clear(request: DesktopStateClearRequest): Promise<DesktopStateClearResult>;
  admission(): Promise<DesktopStateAdmission>;
  loadAccount(
    request: DesktopStateLoadAccountRequest,
  ): Promise<DesktopStateLoadAccountResult>;
  retireAccount(request: DesktopStateRetireAccountRequest): Promise<void>;
  retireRemovedCredential(
    request: DesktopStateRetireRemovedCredentialRequest,
  ): Promise<void>;
  fenceCredentialToken(
    request: DesktopStateFenceCredentialRequest,
  ): Promise<void>;
  onChange(handler: Listener<DesktopStateChange>): Disposable;
  onAdmission(handler: Listener<DesktopStateAdmission>): Disposable;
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
    admission: () =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateAdmission,
      ) as Promise<DesktopStateAdmission>,
    loadAccount: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateLoadAccount,
        request,
      ) as Promise<DesktopStateLoadAccountResult>,
    retireAccount: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateRetireAccount,
        request,
      ) as Promise<void>,
    retireRemovedCredential: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateRetireRemovedCredential,
        request,
      ) as Promise<void>,
    fenceCredentialToken: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateFenceCredential,
        request,
      ) as Promise<void>,
    onChange: (handler) =>
      subscribe<DesktopStateChange>(
        RunnerHostEvent.desktopStateChange,
        handler,
      ),
    onAdmission: (handler) =>
      subscribe<DesktopStateAdmission>(
        RunnerHostEvent.desktopStateAdmission,
        handler,
      ),
  };
}
