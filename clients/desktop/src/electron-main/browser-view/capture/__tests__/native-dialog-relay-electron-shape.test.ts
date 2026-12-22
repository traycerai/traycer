import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ELECTRON_CHANGED =
  "Electron changed: re-verify the dialog relay (`native-dialog-relay.ts`) before bumping.";

describe("installed Electron dialog listener shape", () => {
  it("pins Electron 45 dialog listener markers", () => {
    const packagePath = require.resolve("electron/package.json");
    const packageJson: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
    if (
      typeof packageJson !== "object" ||
      packageJson === null ||
      !("version" in packageJson)
    ) {
      throw new Error(ELECTRON_CHANGED);
    }
    expect(packageJson.version, ELECTRON_CHANGED).toBe("45.8.2");

    const platformBinary =
      process.platform === "darwin"
        ? join(
            dirname(packagePath),
            "dist",
            "Electron.app",
            "Contents",
            "Frameworks",
            "Electron Framework.framework",
            "Versions",
            "A",
            "Electron Framework",
          )
        : process.platform === "win32"
          ? join(dirname(packagePath), "dist", "electron.exe")
          : join(dirname(packagePath), "dist", "electron");
    const binary = readFileSync(platformBinary).toString("latin1");
    // Electron 45 ships V8 snapshot bytecode on Linux, so private callback
    // source and minified implementation strings are not stable binary data.
    // Keep the pin on the listener names and user-visible fallback text that
    // the relay actually depends on.
    for (const marker of [
      "-run-dialog",
      "-cancel-dialogs",
      "prompt() is not supported.",
      "-ready-to-commit-navigation",
    ]) {
      expect(binary.indexOf(marker), ELECTRON_CHANGED).toBeGreaterThanOrEqual(
        0,
      );
    }
  });
});
