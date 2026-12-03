import { app, webContents, type Input, type WebContents } from "electron";
import {
  hostPlatformFromProcessPlatform,
  keyTypesChord,
} from "../browser-view/manager/browser-view-chords";
import { isFromDebugger } from "../browser-view/manager/browser-view-agent-focus";
import { viewReloadItems, type ViewReloadItem } from "./menu-builder";

const receivingTabs = new Map<ViewReloadItem["command"], number>();

export function recordTabReloadKey(
  input: Input,
  tabId: number | undefined,
  platform: NodeJS.Platform,
): void {
  if (platform === "darwin" || input.type !== "keyDown") return;
  const chordPlatform = hostPlatformFromProcessPlatform(platform);
  const item = viewReloadItems(platform).find((candidate) =>
    keyTypesChord(input, candidate.chord, chordPlatform),
  );
  if (item === undefined) return;
  if (tabId === undefined) receivingTabs.delete(item.command);
  else receivingTabs.set(item.command, tabId);
}

export function takeTabReloadKey(
  command: ViewReloadItem["command"],
): number | undefined {
  const tabId = receivingTabs.get(command);
  receivingTabs.delete(command);
  return tabId;
}

/** App pages, native popups and inspectors can type the same accelerators. */
export function watchNonTabReloadKeys(platform: NodeJS.Platform): () => void {
  const watched = new Set<WebContents>();
  const onKey = (_event: Electron.Event, input: Input): void => {
    if (!isFromDebugger(input)) recordTabReloadKey(input, undefined, platform);
  };
  const watch = (page: WebContents): void => {
    if (page.isDestroyed() || page.getType() === "webview" || watched.has(page))
      return;
    watched.add(page);
    page.on("before-input-event", onKey);
    page.once("destroyed", () => watched.delete(page));
  };
  const created = (_event: Electron.Event, page: WebContents): void =>
    watch(page);
  app.on("web-contents-created", created);
  for (const page of webContents.getAllWebContents()) watch(page);
  return () => {
    app.off("web-contents-created", created);
    for (const page of watched) {
      if (!page.isDestroyed()) page.off("before-input-event", onKey);
    }
    watched.clear();
    receivingTabs.clear();
  };
}
