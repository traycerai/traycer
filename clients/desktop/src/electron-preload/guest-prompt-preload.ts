import { contextBridge, ipcRenderer, webFrame } from "electron";
import { GUEST_PROMPT_RELAYED_CHANNEL } from "../ipc-contracts/guest-prompt-channel";

/**
 * Gives a tile's browser guest page Chromium's own `window.prompt` back.
 * Electron replaces it in the page's world with one that throws; a world it
 * does not touch still has the original, which main's dialog relay answers.
 * A page whose prompt nothing would show, such as a popup's, keeps
 * Electron's.
 */
const PRISTINE_WORLD_ID = 1_871;

type Prompt = (message: string, defaultText: string) => string | null;

function isPrompt(value: unknown): value is Prompt {
  return typeof value === "function";
}

webFrame
  .executeJavaScriptInIsolatedWorld(
    PRISTINE_WORLD_ID,
    [{ code: "(message, defaultText) => window.prompt(message, defaultText)" }],
    false,
    (native: unknown) => {
      if (!isPrompt(native)) return;
      const ask: Prompt = (message, defaultText) => {
        if (ipcRenderer.sendSync(GUEST_PROMPT_RELAYED_CHANNEL) !== true) {
          throw new Error("prompt() is not supported.");
        }
        return native(message, defaultText);
      };
      contextBridge.executeInMainWorld({
        func: (relayed: Prompt) => {
          // As Chromium converts them: the bridge would not run a page
          // object's own `toString`.
          window.prompt = function prompt(message, defaultText) {
            return relayed(
              message === undefined ? "" : `${message}`,
              defaultText === undefined ? "" : `${defaultText}`,
            );
          };
        },
        args: [ask],
      });
    },
  )
  .catch(() => undefined);
