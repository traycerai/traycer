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
} from "../ipc-contracts/window-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";

export interface MenuBridgeSurface {
  menu: {
    getSnapshot(): Promise<DesktopMenuSnapshot>;
    onChange(handler: () => void): Disposable;
    executeItem(revision: number, itemId: string): Promise<void>;
    reloadWindow(ignoreCache: boolean): Promise<void>;
    setWindowReloadHandlerReady(ready: boolean): void;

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
  let reloadHandlerReady = false;
  const reloadWindow = async (ignoreCache: boolean): Promise<void> => {
    await ipcRenderer.invoke(RunnerHostInvoke.menuExecuteItem, {
      kind: "reloadWindow",
      ignoreCache,
    });
  };
  // A request sent just before withdrawal can arrive just after the React
  // consumer was removed. The preload still owns that delivery.
  subscribe<MenuCommandPayload>(RunnerHostEvent.menuCommand, ({ command }) => {
    if (
      reloadHandlerReady ||
      (command !== "view.reload" && command !== "view.forceReload")
    )
      return;
    void reloadWindow(command === "view.forceReload").catch(() => undefined);
  });
  return {
    menu: {
      platform: readDesktopRuntimePlatform(),
      getSnapshot: () =>
        ipcRenderer.invoke(
          RunnerHostInvoke.menuGetSnapshot,
        ) as Promise<DesktopMenuSnapshot>,
      executeItem: (revision, itemId) =>
        ipcRenderer.invoke(
          RunnerHostInvoke.menuExecuteItem,
          revision,
          itemId,
        ) as Promise<void>,
      setWindowReloadHandlerReady: (ready) => {
        reloadHandlerReady = ready;
        ipcRenderer.sendSync(RunnerHostInvoke.menuExecuteItem, ready);
      },
      reloadWindow,
      onChange: (handler) =>
        subscribe<void>(RunnerHostEvent.menuChanged, handler),
      onCommand: (handler) =>
        subscribe<MenuCommandPayload>(RunnerHostEvent.menuCommand, handler),
      openTopLevel: (menuId, anchorX, anchorY) =>
        ipcRenderer.invoke(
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
