import { webContents, type Input, type WebContents } from "electron";
import {
  hostPlatformFromProcessPlatform,
  keyTypesChord,
} from "../browser-view/manager/browser-view-chords";
import { isFromDebugger } from "../browser-view/manager/browser-view-agent-focus";
import { viewReloadItems, type ViewReloadItem } from "./menu-builder";
import { pageInUse } from "./reload-focused-page";

/** The View reload item the person's key types, if any. */
export function viewReloadItemFor(
  input: Input,
  platform: NodeJS.Platform,
): ViewReloadItem | undefined {
  if (input.type !== "keyDown") return undefined;
  const chordPlatform = hostPlatformFromProcessPlatform(platform);
  return viewReloadItems(platform).find((item) =>
    keyTypesChord(input, item.chord, chordPlatform),
  );
}

interface ReloadKeyPage {
  readonly id: number;
}

type ReloadCommand = ViewReloadItem["command"];

interface ReloadKey {
  readonly target: number | null;
  count: number;
}

let keySourceId: number | undefined;
const reloadKeys = new Map<ReloadCommand, ReloadKey>();

function livePage(id: number): WebContents | null {
  const page = webContents.fromId(id);
  return page === undefined || page.isDestroyed() ? null : page;
}

/**
 * Electron checks the originating page's shortcut setting when its verdict
 * arrives. Retire a previous source before a different page can run a native
 * reload shortcut: the menu callback alone cannot distinguish the two.
 */
export function noteKeySource(page: ReloadKeyPage): void {
  if (page.id === keySourceId) return;
  if (keySourceId !== undefined && reloadKeys.size > 0) {
    livePage(keySourceId)?.setIgnoreMenuShortcuts(true);
  }
  keySourceId = page.id;
  reloadKeys.clear();
}

/** Record what the native item can reload once the receiving page leaves the key. */
export function noteReloadKey(
  command: ReloadCommand,
  target: ReloadKeyPage | null,
): void {
  const previous = reloadKeys.get(command);
  const id = target?.id ?? null;
  reloadKeys.set(command, {
    target: previous === undefined || previous.target === id ? id : null,
    count: (previous?.count ?? 0) + 1,
  });
}

/** Observe the person's key in a tab before Chromium asks its page. */
export function noteTabKey(
  page: ReloadKeyPage,
  input: Input,
  platform: NodeJS.Platform,
): void {
  noteKeySource(page);
  const item = viewReloadItemFor(input, platform);
  if (item !== undefined) noteReloadKey(item.command, page);
}

/** A native popup owns its reload keys even after another window takes focus. */
export function watchPopupReloadKeys(
  page: Pick<WebContents, "id" | "on" | "setIgnoreMenuShortcuts">,
  platform: NodeJS.Platform,
): void {
  page.on("before-input-event", (_event, input) => {
    if (input.type !== "keyDown") return;
    const agent = isFromDebugger(input);
    page.setIgnoreMenuShortcuts(agent);
    if (agent) return;

    const item = viewReloadItemFor(input, platform);
    if (item === undefined) return;
    noteKeySource(page);
    noteReloadKey(item.command, item.runsForAppPage ? page : null);
  });
}

/** The native shortcut's target. Null means an observed key had no live target. */
export function takeReloadKey(
  command: ReloadCommand,
): WebContents | null | undefined {
  const key = reloadKeys.get(command);
  if (key === undefined) return undefined;
  key.count -= 1;
  if (key.count === 0) reloadKeys.delete(command);
  return key.target === null ? null : livePage(key.target);
}

/**
 * Where the person's focus was as they last pressed in an app page, until
 * they next type there. Chromium moves focus out of a tab for a press on the
 * app page before the page hears it, so the app's menubar, opened by that
 * press, cannot read where focus was.
 */
const pressedFrom = new WeakMap<WebContents, WebContents>();
const lastMenuReload = new WeakMap<WebContents, WebContents>();

/** A menubar reload can leave focus on BODY even though the tab is still in use. */
export function rememberMenuReload(host: WebContents, page: WebContents): void {
  if (page.hostWebContents === host) lastMenuReload.set(host, page);
}

/** The person pressed in `host`, an app page, before focus moved for it. */
export function notePress(host: WebContents): void {
  const page = pageInUse(host);
  const reloaded = lastMenuReload.get(host);
  lastMenuReload.delete(host);
  pressedFrom.set(
    host,
    page === host && reloaded !== undefined && !reloaded.isDestroyed()
      ? reloaded
      : page,
  );
}

/** The person typed in `host`, an app page: a menu they open now opens from there. */
export function noteTyped(host: WebContents): void {
  pressedFrom.delete(host);
  lastMenuReload.delete(host);
}

/**
 * The page the app's menubar acts on, read as it opens: where focus was at
 * the press that opened it, or, opened from the keyboard, where focus is.
 */
export function menubarPage(host: WebContents): WebContents {
  return pressedFrom.get(host) ?? pageInUse(host);
}

let runningMenubarPage: WebContents | null = null;

/** Runs a menubar item with the page it acts on. */
export function runMenubarItem(page: WebContents, run: () => void): void {
  runningMenubarPage = page;
  try {
    run();
  } finally {
    runningMenubarPage = null;
  }
}

/** The page the menubar item now running acts on, if one is running. */
export function menubarItemPage(): WebContents | null {
  return runningMenubarPage;
}
