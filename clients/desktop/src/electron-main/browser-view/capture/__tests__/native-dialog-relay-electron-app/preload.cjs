const { contextBridge, webFrame } = require("electron");

const PRISTINE_WORLD_ID = 1_871;

const promptReady = new Promise((resolve) => {
  webFrame
    .executeJavaScriptInIsolatedWorld(
      PRISTINE_WORLD_ID,
      [
        {
          code: "(message, defaultText) => window.prompt(message, defaultText)",
        },
      ],
      false,
      (nativePrompt) => {
        resolve(typeof nativePrompt === "function" ? nativePrompt : null);
      },
    )
    .catch(() => {
      resolve(null);
    });
});

contextBridge.exposeInMainWorld(
  "__runIsolatedPrompt",
  async (message, defaultText) => {
    const ask = await promptReady;
    if (ask === null) {
      throw new Error("isolated world prompt is unavailable");
    }
    return ask(message, defaultText);
  },
);
