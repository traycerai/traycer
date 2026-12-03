import { contextBridge, ipcRenderer, webFrame } from "electron";
import {
  GUEST_PAGE_COVERED_MARK,
  GUEST_PAGE_KEY_CHANNEL,
  GUEST_PROMPT_RELAYED_CHANNEL,
} from "../ipc-contracts/guest-page-channels";
import { installPageKeyCheck } from "./guest-page-keys";

// Every frame of a guest's page runs this preload (its webview prefs turn
// `nodeIntegrationInSubFrames` on, `webview-guest-birth.ts`), and a key
// reaches only the frame it is typed in.
contextBridge.executeInMainWorld({
  func: installPageKeyCheck,
  args: [
    (report: unknown) => {
      ipcRenderer.send(GUEST_PAGE_KEY_CHANNEL, report);
    },
    GUEST_PAGE_COVERED_MARK,
  ],
});

/**
 * Gives a tile's browser guest page Chromium's own `window.prompt` back.
 * Electron replaces it in the page's world with one that throws; a world it
 * does not touch still has the original, which main's dialog relay answers.
 * A page whose prompt nothing would show, such as a popup's, keeps
 * Electron's, and so does an iframe's page.
 */
const PRISTINE_WORLD_ID = 1_871;

type Prompt = (message: string, defaultText: string) => string | null;

function isPrompt(value: unknown): value is Prompt {
  return typeof value === "function";
}

if (window.top === window) {
  webFrame
    .executeJavaScriptInIsolatedWorld(
      PRISTINE_WORLD_ID,
      [
        {
          code: "(message, defaultText) => window.prompt(message, defaultText)",
        },
      ],
      false,
      (native: unknown) => {
        if (!isPrompt(native)) return;
        const relayed = (): boolean =>
          ipcRenderer.sendSync(GUEST_PROMPT_RELAYED_CHANNEL) === true;
        contextBridge.executeInMainWorld({
          func: (isRelayed: () => boolean, ask: Prompt) => {
            window.prompt = function prompt(message, defaultText) {
              // Electron's own throws before it reads an argument.
              if (!isRelayed()) throw new Error("prompt() is not supported.");
              // As Chromium converts them: the bridge would not run a page
              // object's own `toString`.
              return ask(
                message === undefined ? "" : `${message}`,
                defaultText === undefined ? "" : `${defaultText}`,
              );
            };
          },
          args: [relayed, native],
        });
      },
    )
    .catch(() => undefined);
}
