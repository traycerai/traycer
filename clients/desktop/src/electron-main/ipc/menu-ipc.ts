import {
  requestWindowReload,
  respondToWindowReload,
  setWindowReloadDialogAvailable,
  setWindowReloadDirty,
} from "../menu/window-reload-controller";
import {
  readApplicationMenuSnapshot,
  executeApplicationMenuItem,
  resolveMouseMenuReload,
} from "../menu/application-menu-snapshot";
import { BrowserWindow, Menu } from "electron";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import {
  desktopTopLevelMenuItemId,
  isDesktopTopLevelMenuId,
} from "../../ipc-contracts/window-types";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";
import { cssPixelsToWindowDips } from "../windows/css-pixel-scale";
import {
  reportMenuReloadSession,
  takeMenuReloadTarget,
  reloadMenuPage,
} from "../menu/reload-focused-page";

/**
 * Renderer menubars reuse Electron's canonical menu definitions and actions.
 * The native popup entry point remains available to existing desktop callers.
 */
export function registerMenuIpc(bridge: RunnerIpcBridge): void {
  // Record the document verdict and UI availability as independent facts.
  bridge.handleSync(RunnerHostInvoke.menuExecuteItem, (event, fact) => {
    if (typeof fact === "object" && fact !== null && "kind" in fact) {
      if (
        fact.kind === "mouseMenuReload" &&
        "revision" in fact &&
        typeof fact.revision === "number" &&
        Number.isSafeInteger(fact.revision) &&
        "itemId" in fact &&
        typeof fact.itemId === "string"
      ) {
        try {
          const { window, ignoreCache } = resolveMouseMenuReload(
            event.sender,
            fact.revision,
            fact.itemId,
          );
          const target = takeMenuReloadTarget(event.sender);
          const windowId = bridge.resolveSenderWindowId(event);
          reloadMenuPage(
            window,
            ignoreCache,
            (owner, cache) => {
              if (windowId === null) return false;
              requestWindowReload(owner, windowId, cache);
              return true;
            },
            (webContentsId, cache) =>
              bridge.reloadBrowserTab(webContentsId, cache),
            target,
          );
          return { ok: true };
        } catch (error) {
          reportMenuReloadSession(event.sender, "close", "mouse");
          return {
            ok: false,
            error:
              error instanceof Error
                ? error.message
                : "This application menu action is unavailable.",
          };
        }
      }
      if (
        fact.kind === "menuSession" &&
        "phase" in fact &&
        (fact.phase === "open" || fact.phase === "close") &&
        "modality" in fact &&
        (fact.modality === "mouse" || fact.modality === "keyboard")
      ) {
        reportMenuReloadSession(event.sender, fact.phase, fact.modality);
        return null;
      }
      if (
        fact.kind === "windowReloadDirty" &&
        "dirty" in fact &&
        typeof fact.dirty === "boolean"
      ) {
        setWindowReloadDirty(event.sender, fact.dirty);
        return null;
      }
      if (
        fact.kind === "windowReloadDialogAvailable" &&
        "available" in fact &&
        typeof fact.available === "boolean"
      ) {
        setWindowReloadDialogAvailable(event.sender, fact.available);
        return null;
      }
    }
    throw new Error("Invalid window reload fact");
  });
  bridge.handleInvoke(RunnerHostInvoke.menuGetSnapshot, (event) => {
    if (process.platform !== "win32" && process.platform !== "linux")
      return { revision: 0, menus: [] };
    return readApplicationMenuSnapshot(event.sender);
  });
  bridge.handleInvoke(
    RunnerHostInvoke.menuExecuteItem,
    (event, revision: unknown, itemId: unknown) => {
      if (
        typeof revision === "object" &&
        revision !== null &&
        "kind" in revision
      ) {
        if (
          revision.kind === "requestWindowReload" &&
          "ignoreCache" in revision &&
          typeof revision.ignoreCache === "boolean"
        ) {
          const window = BrowserWindow.fromWebContents(event.sender);
          const windowId = bridge.resolveSenderWindowId(event);
          if (window !== null && windowId !== null && !window.isDestroyed()) {
            requestWindowReload(window, windowId, revision.ignoreCache);
          }
          return;
        }
        if (
          revision.kind === "windowReloadDecision" &&
          "requestId" in revision &&
          typeof revision.requestId === "string" &&
          "decision" in revision &&
          (revision.decision === "confirm" ||
            revision.decision === "cancel" ||
            revision.decision === "unavailable")
        ) {
          respondToWindowReload(
            event.sender,
            revision.requestId,
            revision.decision,
          );
          return;
        }
        throw new Error("Invalid window reload request");
      }
      if (process.platform !== "win32" && process.platform !== "linux") return;
      if (
        typeof revision !== "number" ||
        !Number.isSafeInteger(revision) ||
        typeof itemId !== "string"
      ) {
        throw new Error("menu.executeItem requires a revision and item id");
      }
      executeApplicationMenuItem(event.sender, revision, itemId);
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.menuOpenTopLevel,
    (event, menuId: unknown, anchorX: unknown, anchorY: unknown) => {
      if (process.platform !== "win32" && process.platform !== "linux") return;
      if (!isDesktopTopLevelMenuId(menuId)) {
        throw new Error("menu.openTopLevel requires a known menu id");
      }
      const x = readMenuAnchor(anchorX, "x");
      const y = readMenuAnchor(anchorY, "y");
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window === null || window.isDestroyed()) return;

      const applicationMenu = Menu.getApplicationMenu();
      const submenu = applicationMenu?.getMenuItemById(
        desktopTopLevelMenuItemId(menuId),
      )?.submenu;
      if (submenu === undefined) return;

      // DOMRect coordinates are CSS pixels. BrowserWindow popup coordinates
      // are device-independent screen pixels, so account for page zoom before
      // anchoring the native submenu beneath its renderer label.
      const zoomFactor = window.webContents.getZoomFactor();
      submenu.popup({
        window,
        x: scaleMenuAnchor(x, zoomFactor),
        y: scaleMenuAnchor(y, zoomFactor),
      });
    },
  );
}

export function scaleMenuAnchor(value: number, zoomFactor: number): number {
  return cssPixelsToWindowDips(Math.max(0, value), zoomFactor);
}

function readMenuAnchor(value: unknown, axis: "x" | "y"): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`menu.openTopLevel requires a finite ${axis} coordinate`);
  }
  return value;
}
