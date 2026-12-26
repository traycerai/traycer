import { watchReadingPlace } from "./guest-reading-place";
import { contextBridge, ipcRenderer, webFrame } from "electron";
import { GUEST_PROMPT_RELAYED_CHANNEL } from "../ipc-contracts/guest-prompt-channel";
import {
  answerEmbedQuestions,
  claimFramePresses,
  offerGuestFrames,
} from "./guest-frame-presses";

/**
 * Gives a tile's browser guest page Chromium's own `window.prompt` back.
 * Electron replaces it in the page's world with one that throws; a world it
 * does not touch still has the original, which main's dialog relay answers.
 * A page whose prompt nothing would show, such as a popup's, keeps
 * Electron's. This preload only runs in the main frame.
 */
const PRISTINE_WORLD_ID = 1_871;

type Prompt = (message: string, defaultText: string) => string | null;

function isPrompt(value: unknown): value is Prompt {
  return typeof value === "function";
}

if (window === window.top) watchReadingPlace();
claimFramePresses();
offerGuestFrames();
answerEmbedQuestions();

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
