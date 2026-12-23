// @vitest-environment node

import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const rendererDirectory = fileURLToPath(new URL("../", import.meta.url));
const desktopTsconfig = fileURLToPath(
  new URL("../../../tsconfig.json", import.meta.url),
);
const displayMessage = "Could not read the local path. Check file access.";

// Electron needs a display even for a hidden BrowserWindow.
it.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "preserves the display error across context isolation and logs only the unhandled fault",
  async () => {
    const executable: unknown = require("electron");
    if (typeof executable !== "string")
      throw new Error("Missing Electron binary");
    const directory = await mkdtemp(join(tmpdir(), "traycer-fault-console-"));
    try {
      await Promise.all([
        build({
          stdin: {
            contents: `
              import { contextBridge } from "electron";
              import { invokeRunnerHost } from "../electron-preload/runner-host-invoke";
              contextBridge.exposeInMainWorld("runnerHostTransport", {
                read: () => invokeRunnerHost("runnerHost:fixture:read"),
              });
            `,
            resolveDir: rendererDirectory,
          },
          tsconfig: desktopTsconfig,
          bundle: true,
          platform: "node",
          external: ["electron"],
          outfile: join(directory, "preload.cjs"),
        }),
        build({
          stdin: {
            contents: `
              import {
                logUnhandledRunnerHostRejection,
                restoreRunnerHostErrors,
              } from "./restore-runner-host-errors";
              window.addEventListener("unhandledrejection", logUnhandledRunnerHostRejection);
              window.addEventListener("unhandledrejection", () => {
                // Console messages for the rejection precede this next task.
                setTimeout(() => console.log("console complete"), 0);
              }, { once: true });
              const runnerHost = restoreRunnerHostErrors(window.runnerHostTransport);
              runnerHost.read().catch((error) => {
                if (error instanceof Error && error.message === ${JSON.stringify(displayMessage)}) {
                  console.log("display preserved");
                }
                void runnerHost.read();
              });
            `,
            resolveDir: rendererDirectory,
          },
          tsconfig: desktopTsconfig,
          bundle: true,
          outfile: join(directory, "renderer.js"),
        }),
        writeFile(
          join(directory, "index.html"),
          `<!doctype html>
          <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'">
          <script src="./renderer.js"></script>`,
        ),
        writeFile(
          join(directory, "main.cjs"),
          `
            const { app, BrowserWindow, ipcMain } = require("electron");
            const { join } = require("node:path");
            app.setPath("userData", __dirname);
            app.whenReady().then(async () => {
              ipcMain.handle("runnerHost:fixture:read", () => ({
                runnerHostFault: { code: "EACCES", name: "Error" },
                displayMessage: ${JSON.stringify(displayMessage)},
              }));
              const window = new BrowserWindow({
                show: false,
                webPreferences: {
                  contextIsolation: true,
                  sandbox: true,
                  preload: join(__dirname, "preload.cjs"),
                },
              });
              const messages = [];
              window.webContents.on("console-message", ({ message }) => {
                if (message === "console complete") {
                  process.stdout.write("RESULT " + JSON.stringify(messages) + "\\n", () => app.exit(0));
                } else {
                  messages.push(message);
                }
              });
              await window.loadFile(join(__dirname, "index.html"));
            }).catch((error) => {
              console.error(error);
              app.exit(1);
            });
          `,
        ),
      ]);
      const { stdout } = await promisify(execFile)(
        executable,
        [join(directory, "main.cjs")],
        { timeout: 15_000 },
      );
      const result = stdout
        .split("\n")
        .find((line) => line.startsWith("RESULT "));
      if (result === undefined)
        throw new Error("Missing renderer console output");
      const messages: unknown = JSON.parse(result.slice("RESULT ".length));
      expect(messages).toEqual([
        "display preserved",
        "Runner host fault: Error (EACCES)",
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  20_000,
);
