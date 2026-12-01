import { ipcRenderer } from "electron";
import type {
  LegacyImportAnswer,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import type {
  DesktopStateAdmission,
  DesktopStateAwaitDurableRequest,
  DesktopStateAwaitDurableResult,
  DesktopStateChange,
  DesktopStateClearRequest,
  DesktopStateClearResult,
  DesktopStateLoadAccountRequest,
  DesktopStateLoadAccountResult,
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
  DesktopStateWriteAdmission,
  DesktopStateWriteResult,
} from "../ipc-contracts/desktop-state-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable, type Listener } from "./subscribe";
import { readSyncNumber } from "./sync-bootstrap";

/** `window.runnerHost.desktopState`: the contract in `desktop-state-types.ts`. */
export interface DesktopStateBridge {
  /** The clear main had accepted when this document began; `0` if it declined. */
  readonly noticeFrom: number;
  open(request: DesktopStateOpenRequest): Promise<DesktopStateSnapshot>;
  setItem(
    request: DesktopStateSetItemRequest & DesktopStateWriteAdmission,
  ): Promise<DesktopStateWriteResult>;
  removeItem(
    request: DesktopStateRemoveItemRequest & DesktopStateWriteAdmission,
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
  awaitDurable(
    request: DesktopStateAwaitDurableRequest,
  ): Promise<DesktopStateAwaitDurableResult>;
  /** Take in, once, what an earlier build kept in Chromium (`LegacyImportRequest`). */
  importLegacy(request: LegacyImportRequest): Promise<LegacyImportAnswer>;
  clear(request: DesktopStateClearRequest): Promise<DesktopStateClearResult>;
  admission(): Promise<DesktopStateAdmission>;
  loadAccount(
    request: DesktopStateLoadAccountRequest,
  ): Promise<DesktopStateLoadAccountResult>;
  onChange(handler: Listener<DesktopStateChange>): Disposable;
  onAdmission(handler: Listener<DesktopStateAdmission>): Disposable;
}

export function buildDesktopStateBridge(): DesktopStateBridge {
  return {
    noticeFrom: readSyncNumber(RunnerHostSync.desktopStateNoticeFrom, 0),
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
    awaitDurable: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateAwaitDurable,
        request,
      ) as Promise<DesktopStateAwaitDurableResult>,
    importLegacy: (request) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.desktopStateImportLegacy,
        request,
      ) as Promise<LegacyImportAnswer>,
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
