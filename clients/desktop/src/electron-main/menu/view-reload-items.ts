import type { ChordString } from "@traycer-clients/shared/keybindings/chord-core";
import {
  keyTypesChord,
  type BrowserViewKeyInput,
  type HostPlatform,
} from "../browser-view/manager/browser-view-chords";

export interface ViewReloadItem {
  readonly label: string;
  readonly command: "view.reload" | "view.forceReload";
  readonly accelerator: string;
  /** `accelerator` as a chord, which the shared key matching reads. */
  readonly chord: ChordString;
  /**
   * Whether the accelerator runs the item for a key the app page leaves
   * unconsumed. Off macOS a terminal or composer keeps Ctrl+R, so Reload's
   * runs for a browser tab's key only.
   */
  readonly runsForAppPage: boolean;
}

/** The View menu's reload items. */
export function viewReloadItems(
  platform: NodeJS.Platform,
): readonly ViewReloadItem[] {
  return [
    {
      label: "Reload",
      command: "view.reload",
      accelerator: "CmdOrCtrl+R",
      chord: "mod+r",
      runsForAppPage: platform === "darwin",
    },
    {
      label: "Force Reload",
      command: "view.forceReload",
      accelerator: "Shift+CmdOrCtrl+R",
      chord: "mod+shift+r",
      runsForAppPage: true,
    },
  ];
}

/** Which of `items` a key is. */
export function reloadItemFor(
  input: BrowserViewKeyInput,
  items: readonly ViewReloadItem[],
  platform: HostPlatform,
): ViewReloadItem | undefined {
  return items.find((item) => keyTypesChord(input, item.chord, platform));
}

/**
 * macOS with a DevTools port or pipe open: the View menu's reload items carry
 * no key equivalent, since a client's CDP `keyDown` never reaches
 * `before-input-event` and would match one. Main runs them for the person's
 * key from the page's `before-input-event` instead, before the page sees it.
 * Off macOS the port is never read.
 */
export function reloadKeysRunInMain(
  platform: NodeJS.Platform | HostPlatform,
  isRemoteDebuggingOn: () => boolean,
): boolean {
  return platform === "darwin" && isRemoteDebuggingOn();
}
