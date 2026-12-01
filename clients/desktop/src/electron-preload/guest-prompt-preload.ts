import { contextBridge, webFrame } from "electron";

/**
 * Gives a browser guest's page Chromium's own `window.prompt` back. Electron
 * replaces it in the page's world with one that throws; a world it does not
 * touch still has the original, which main's dialog relay answers.
 */
const PRISTINE_WORLD_ID = 1_871;

type Prompt = (message: string, defaultText: string) => string | null;

webFrame
  .executeJavaScriptInIsolatedWorld(
    PRISTINE_WORLD_ID,
    [{ code: "(message, defaultText) => window.prompt(message, defaultText)" }],
    false,
    (native: unknown) => {
      if (typeof native !== "function") return;
      contextBridge.executeInMainWorld({
        func: (ask: Prompt) => {
          // As Chromium converts them: the bridge would not run a page
          // object's own `toString`.
          window.prompt = function prompt(message, defaultText) {
            return ask(
              message === undefined ? "" : `${message}`,
              defaultText === undefined ? "" : `${defaultText}`,
            );
          };
        },
        args: [native],
      });
    },
  )
  .catch(() => undefined);
