import { invokeRunnerHost } from "./runner-host-invoke";
import type {
  LegacyImportAnswer,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import type {
  DesktopOpeningDraftRequest,
  OpeningDraftResult,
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
  currentClearRevision(): number;
  openingDraft?(
    request: DesktopOpeningDraftRequest,
  ): Promise<OpeningDraftResult>;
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
    currentClearRevision: () =>
      readSyncNumber(RunnerHostSync.desktopStateNoticeFrom, -1),
    openingDraft: (request) =>
      invokeRunnerHost<OpeningDraftResult>(
        RunnerHostInvoke.desktopStateOpeningDraft,
        request,
      ),
    open: (request) =>
      invokeRunnerHost<DesktopStateSnapshot>(
        RunnerHostInvoke.desktopStateOpen,
        request,
      ),
    setItem: (request) =>
      invokeRunnerHost<DesktopStateWriteResult>(
        RunnerHostInvoke.desktopStateSetItem,
        request,
      ),
    removeItem: (request) =>
      invokeRunnerHost<DesktopStateRemoveResult>(
        RunnerHostInvoke.desktopStateRemoveItem,
        request,
      ),
    saveConfirmed: (request) =>
      invokeRunnerHost<DesktopStateSaveConfirmedResult>(
        RunnerHostInvoke.desktopStateSaveConfirmed,
        request,
      ),
    setPins: (request) =>
      invokeRunnerHost<DesktopStateWriteResult>(
        RunnerHostInvoke.desktopStateSetPins,
        request,
      ),
    setClearTime: (request) =>
      invokeRunnerHost<DesktopStateWriteResult>(
        RunnerHostInvoke.desktopStateSetClearTime,
        request,
      ),
    markSeen: (request) =>
      invokeRunnerHost<DesktopStateWriteResult>(
        RunnerHostInvoke.desktopStateMarkSeen,
        request,
      ),
    awaitDurable: (request) =>
      invokeRunnerHost<DesktopStateAwaitDurableResult>(
        RunnerHostInvoke.desktopStateAwaitDurable,
        request,
      ),
    importLegacy: (request) =>
      invokeRunnerHost<LegacyImportAnswer>(
        RunnerHostInvoke.desktopStateImportLegacy,
        request,
      ),
    clear: (request) =>
      invokeRunnerHost<DesktopStateClearResult>(
        RunnerHostInvoke.desktopStateClear,
        request,
      ),
    admission: () =>
      invokeRunnerHost<DesktopStateAdmission>(
        RunnerHostInvoke.desktopStateAdmission,
      ),
    loadAccount: (request) =>
      invokeRunnerHost<DesktopStateLoadAccountResult>(
        RunnerHostInvoke.desktopStateLoadAccount,
        request,
      ),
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
