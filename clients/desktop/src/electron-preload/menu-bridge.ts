import { invokeRunnerHost } from "./runner-host-invoke";
import { ipcRenderer } from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  DesktopRuntimePlatform,
  DesktopMenuSnapshot,
  DesktopTopLevelMenuId,
  MenuCommandPayload,
  WindowReloadDecision,
} from "../ipc-contracts/window-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";

export interface MenuBridgeSurface {
  menu: {
    getSnapshot(): Promise<DesktopMenuSnapshot>;
    onChange(handler: () => void): Disposable;
    executeItem(
      revision: number,
      itemId: string,
      modality: "mouse" | "keyboard",
    ): Promise<void>;
    reportMenuSession(
      phase: "open" | "close",
      modality: "mouse" | "keyboard",
    ): void;
    requestWindowReload(ignoreCache: boolean): Promise<void>;
    setWindowReloadDirty(dirty: boolean): void;
    setWindowReloadDialogAvailable(available: boolean): void;
    onWindowReloadCommand(handler: Listener<MenuCommandPayload>): Disposable;
    respondToWindowReload(
      requestId: string,
      decision: WindowReloadDecision,
    ): Promise<void>;

    readonly platform: DesktopRuntimePlatform;
    onCommand(handler: Listener<MenuCommandPayload>): Disposable;
    openTopLevel(
      menuId: DesktopTopLevelMenuId,
      anchorX: number,
      anchorY: number,
    ): Promise<void>;
  };
}

export function buildMenuBridge(): MenuBridgeSurface {
  let reloadHandler: Listener<MenuCommandPayload> | null = null;
  const respondToWindowReload = async (
    requestId: string,
    decision: WindowReloadDecision,
  ): Promise<void> => {
    await invokeRunnerHost(RunnerHostInvoke.menuExecuteItem, {
      kind: "windowReloadDecision",
      requestId,
      decision,
    });
  };
  subscribe<MenuCommandPayload>(RunnerHostEvent.menuCommand, (payload) => {
    if (payload.reloadRequestId === undefined) return;
    try {
      if (reloadHandler !== null) {
        reloadHandler(payload);
        return;
      }
    } catch {
      // Main owns the native fallback if this subscriber can't answer.
    }
    if (payload.command !== "view.cancelReload") {
      void respondToWindowReload(payload.reloadRequestId, "unavailable").catch(
        () => undefined,
      );
    }
  });
  return {
    menu: {
      platform: readDesktopRuntimePlatform(),
      getSnapshot: () =>
        invokeRunnerHost(
          RunnerHostInvoke.menuGetSnapshot,
        ) as Promise<DesktopMenuSnapshot>,
      executeItem: (revision, itemId, modality) => {
        if (
          modality === "mouse" &&
          (itemId === "view/0" || itemId === "view/1")
        ) {
          const result: unknown = ipcRenderer.sendSync(
            RunnerHostInvoke.menuExecuteItem,
            { kind: "mouseMenuReload", revision, itemId },
          );
          if (
            typeof result === "object" &&
            result !== null &&
            "ok" in result &&
            result.ok === true
          )
            return Promise.resolve();
          const message =
            typeof result === "object" &&
            result !== null &&
            "error" in result &&
            typeof result.error === "string"
              ? result.error
              : "This application menu action is unavailable.";
          return Promise.reject(new Error(message));
        }
        return invokeRunnerHost(
          RunnerHostInvoke.menuExecuteItem,
          revision,
          itemId,
        ) as Promise<void>;
      },
      reportMenuSession: (phase, modality) => {
        ipcRenderer.sendSync(RunnerHostInvoke.menuExecuteItem, {
          kind: "menuSession",
          phase,
          modality,
        });
      },
      requestWindowReload: async (ignoreCache) => {
        await invokeRunnerHost(RunnerHostInvoke.menuExecuteItem, {
          kind: "requestWindowReload",
          ignoreCache,
        });
      },
      setWindowReloadDirty: (dirty) => {
        ipcRenderer.sendSync(RunnerHostInvoke.menuExecuteItem, {
          kind: "windowReloadDirty",
          dirty,
        });
      },
      setWindowReloadDialogAvailable: (available) => {
        ipcRenderer.sendSync(RunnerHostInvoke.menuExecuteItem, {
          kind: "windowReloadDialogAvailable",
          available,
        });
      },
      onWindowReloadCommand: (handler) => {
        reloadHandler = handler;
        return {
          dispose: () => {
            if (reloadHandler === handler) reloadHandler = null;
          },
        };
      },
      respondToWindowReload,
      onChange: (handler) =>
        subscribe<void>(RunnerHostEvent.menuChanged, handler),
      onCommand: (handler) =>
        subscribe<MenuCommandPayload>(RunnerHostEvent.menuCommand, handler),
      openTopLevel: (menuId, anchorX, anchorY) =>
        invokeRunnerHost(
          RunnerHostInvoke.menuOpenTopLevel,
          menuId,
          anchorX,
          anchorY,
        ) as Promise<void>,
    },
  };
}

function readDesktopRuntimePlatform(): DesktopRuntimePlatform {
  if (process.platform === "darwin" || process.platform === "win32") {
    return process.platform;
  }
  return "linux";
}
