import { useDesktopHome } from "../../scripts/test-home";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Runtimes that cache the startup home ignore changes to HOME and USERPROFILE.
// Re-pointing `homedir` on the module object covers every consumer in the
// worker: `node:os` and `os` resolve to the same builtin instance, so
// first-party `import { homedir } from "node:os"` call sites and
// electron-log's internal `require("os")` (which is how its file transport
// finds `~/Library/Logs` - previously appending test noise to the REAL
// user log) all follow the env from here on, on every runtime.
//
// The baseline below points at a per-worker temp dir so suites that never
// touch HOME are sandboxed too. Suites that redirect HOME per test keep
// doing so through `sandboxHome()` (src/electron-main/__tests__/
// sandbox-home.ts), whose tripwire refuses to run the test when this file
// was never loaded to make the redirect effective - `bun test` (Bun's own
// runner) ignores vitest setup files entirely, so the tripwire is the
// backstop there.

const baselineHome = mkdtempSync(
  join(os.tmpdir(), "traycer-desktop-tests-home-"),
);
// The platform app-dir env family short-circuits homedir()-based
// resolution: electron-log's Linux logs path is `XDG_CONFIG_HOME ||
// ~/.config` and its Windows path is `APPDATA || ~\AppData\Roaming`, and
// GitHub's ubuntu runners EXPORT XDG_CONFIG_HOME - so without re-pointing
// these, the sandbox leaks back to the real home exactly where CI runs.
process.env.XDG_CONFIG_HOME = join(baselineHome, ".config");
process.env.XDG_DATA_HOME = join(baselineHome, ".local", "share");
process.env.XDG_STATE_HOME = join(baselineHome, ".local", "state");
process.env.XDG_CACHE_HOME = join(baselineHome, ".cache");
if (process.platform === "win32") {
  process.env.APPDATA = join(baselineHome, "AppData", "Roaming");
  process.env.LOCALAPPDATA = join(baselineHome, "AppData", "Local");
}

useDesktopHome(baselineHome);

afterAll(() => {
  rmSync(baselineHome, { recursive: true, force: true });
});
