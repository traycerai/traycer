import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ELECTRON_CHANGED =
  "Electron changed: re-verify the dialog relay (`native-dialog-relay.ts`) before bumping.";

describe("installed Electron dialog listener shape", () => {
  it("pins the version and embedded built-in dialog callbacks", () => {
    const packagePath = require.resolve("electron/package.json");
    const packageJson: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
    if (
      typeof packageJson !== "object" ||
      packageJson === null ||
      !("version" in packageJson)
    ) {
      throw new Error(ELECTRON_CHANGED);
    }
    expect(packageJson.version, ELECTRON_CHANGED).toBe("42.11.12");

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
    expect(
      binary.indexOf('this.on("-run-dialog",async(e,t)=>'),
      ELECTRON_CHANGED,
    ).toBeGreaterThanOrEqual(0);
    expect(
      binary.indexOf('"prompt"===e.dialogType)return t(!1,"")'),
      ELECTRON_CHANGED,
    ).toBeGreaterThanOrEqual(0);
    // What `guest-prompt-preload.ts` undoes in a guest's page.
    expect(
      binary.indexOf("prompt() is not supported."),
      ELECTRON_CHANGED,
    ).toBeGreaterThanOrEqual(0);
    expect(
      binary.indexOf(
        'this.on("-cancel-dialogs",()=>{for(const e of l)e.abort()',
      ),
      ELECTRON_CHANGED,
    ).toBeGreaterThanOrEqual(0);
    // The relay converts a passed-through dialog by aborting Electron's box: the aborted box's answer must be dropped.
    expect(
      binary.indexOf("if(a.signal.aborted||this.isDestroyed())return;"),
      ELECTRON_CHANGED,
    ).toBeGreaterThanOrEqual(0);
    // The relay dismisses dialogs that would hold a navigation's commit.
    expect(
      binary.indexOf("-ready-to-commit-navigation"),
      ELECTRON_CHANGED,
    ).toBeGreaterThanOrEqual(0);
  });
});
