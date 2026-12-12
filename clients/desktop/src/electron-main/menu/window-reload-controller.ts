import { randomUUID } from "node:crypto";
import { dialog, type BrowserWindow, type WebContents } from "electron";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import type {
  MenuCommandPayload,
  WindowReloadDecision,
} from "../../ipc-contracts/window-types";
import { log } from "../app/logger";

interface ReloadRequest {
  readonly id: string;
  readonly window: BrowserWindow;
  readonly windowId: string;
  readonly ignoreCache: boolean;
  presentedInApp: boolean;
}

interface WindowReloadState {
  dirty: boolean;
  dialogAvailable: boolean;
  responsive: boolean;
  request: ReloadRequest | null;
}

const windows = new WeakMap<WebContents, WindowReloadState>();

function stateFor(contents: WebContents): WindowReloadState {
  const existing = windows.get(contents);
  if (existing !== undefined) return existing;

  const state: WindowReloadState = {
    dirty: false,
    dialogAvailable: false,
    responsive: true,
    request: null,
  };
  windows.set(contents, state);
  const reset = () => {
    state.dirty = false;
    state.dialogAvailable = false;
    state.responsive = true;
    state.request = null;
  };
  // A failed or same-document navigation leaves the current document alive.
  // A committed replacement retires its verdict and pending approvals.
  contents.on("did-navigate", reset);
  contents.on("render-process-gone", reset);
  contents.on("unresponsive", () => {
    state.responsive = false;
    if (state.request?.presentedInApp === true) {
      void showNativeConfirmation(state, state.request);
    }
  });
  contents.on("responsive", () => {
    state.responsive = true;
  });
  return state;
}

export function setWindowReloadDirty(
  contents: WebContents,
  dirty: boolean,
): void {
  stateFor(contents).dirty = dirty;
}

export function setWindowReloadDialogAvailable(
  contents: WebContents,
  available: boolean,
): void {
  const state = stateFor(contents);
  state.dialogAvailable = available;
  if (!available && state.request?.presentedInApp === true) {
    void showNativeConfirmation(state, state.request);
  }
}

let reloadsRefused = false;
const reloadsDeferredWhileRefused: (() => void)[] = [];

/**
 * True while an authorized exit is under way: no renderer may be replaced. A
 * recovery reload deferred meanwhile runs once the exit is abandoned.
 */
export function refuseWindowReloads(refused: boolean): void {
  reloadsRefused = refused;
  if (refused) return;
  for (const resume of reloadsDeferredWhileRefused.splice(0)) resume();
}

/** Holds a recovery reload back while reloads are refused; false if they are not. */
export function deferReloadWhileRefused(resume: () => void): boolean {
  if (!reloadsRefused) return false;
  reloadsDeferredWhileRefused.push(resume);
  return true;
}

export function windowReloadsRefused(): boolean {
  return reloadsRefused;
}

function reload(contents: WebContents, ignoreCache: boolean): void {
  if (reloadsRefused || contents.isDestroyed()) return;
  if (ignoreCache) contents.reloadIgnoringCache();
  else contents.reload();
}

async function showNativeConfirmation(
  state: WindowReloadState,
  request: ReloadRequest,
): Promise<void> {
  const { window, windowId, id, ignoreCache } = request;
  if (window.isDestroyed()) {
    state.request = null;
    return;
  }
  if (request.presentedInApp) {
    request.presentedInApp = false;
    try {
      window.webContents.send(RunnerHostEvent.menuCommand, {
        command: "view.cancelReload",
        windowId,
        reloadRequestId: id,
      } satisfies MenuCommandPayload);
    } catch {
      // The app dialog is already unavailable. The native prompt still works.
    }
  }
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: "warning",
      message: "You have unsynced changes.",
      detail: "They'll be discarded if you reload this window now.",
      buttons: ["Reload anyway", "Keep open"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (state.request !== request) return;
    state.request = null;
    if (response === 0 && !window.isDestroyed()) {
      reload(window.webContents, ignoreCache);
    }
  } catch (error) {
    if (state.request === request) state.request = null;
    log.warn("[menu] window reload confirmation failed", error);
  }
}

export function requestWindowReload(
  window: BrowserWindow,
  windowId: string,
  ignoreCache: boolean,
): void {
  const contents = window.webContents;
  const state = stateFor(contents);
  if (!state.dirty) {
    reload(contents, ignoreCache);
    return;
  }
  if (state.request !== null) return;

  // This request owns its original cache mode and is retired with the document.
  const request: ReloadRequest = {
    id: randomUUID(),
    window,
    windowId,
    ignoreCache,
    presentedInApp: false,
  };
  state.request = request;
  if (state.dialogAvailable && state.responsive && !contents.isCrashed()) {
    request.presentedInApp = true;
    try {
      contents.send(RunnerHostEvent.menuCommand, {
        command: ignoreCache ? "view.forceReload" : "view.reload",
        windowId,
        reloadRequestId: request.id,
      } satisfies MenuCommandPayload);
      return;
    } catch {
      request.presentedInApp = false;
    }
  }
  void showNativeConfirmation(state, request);
}

export function respondToWindowReload(
  contents: WebContents,
  requestId: string,
  decision: WindowReloadDecision,
): void {
  const state = windows.get(contents);
  const request = state?.request;
  if (
    state === undefined ||
    request === undefined ||
    request === null ||
    request.id !== requestId ||
    !request.presentedInApp
  )
    return;

  if (decision === "unavailable") {
    void showNativeConfirmation(state, request);
    return;
  }
  state.request = null;
  if (decision === "confirm") reload(contents, request.ignoreCache);
}
