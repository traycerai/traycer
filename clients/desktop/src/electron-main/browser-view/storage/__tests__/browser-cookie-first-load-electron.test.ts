// @vitest-environment node
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { build } from "esbuild";

// A remote partition's observer takes no startup window (see
// BROWSER_COOKIE_REMOVAL_GRACE_MS): what keeps a persisted partition's
// first-load cleanup out of `removedKeys` is only the cause Chromium labels it
// with. This pins that against the installed Electron. The first run writes a
// cookie that expires on disk; the second loads the store with the real
// observer attached, configured as RemoteNetworks configures it. An Electron
// bump that fails this means rechecking the remote-partition removal filter
// against CookieMonster's `kChangeCauseMapping`, not updating the expected
// cause.

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const ELECTRON_APP_DIR = path.join(
  import.meta.dirname,
  "first-load-electron-app",
);
const OBSERVER_MODULE = path.join(
  DESKTOP_ROOT,
  "src/electron-main/browser-view/storage/browser-cookie-change-observer.ts",
);
const RUN_TIMEOUT_MS = 90_000;
/** Per run, inside `RUN_TIMEOUT_MS` for both, so a stalled app is killed before the hook gives up. */
const APP_DEADLINE_MS = 30_000;
/** Past `stale`'s expiry before the second run starts. */
const EXPIRY_MARGIN_MS = 500;

const writeReportSchema = z.object({
  result: z.object({ expiresAtMs: z.number() }),
});
const loadReportSchema = z.object({
  result: z.object({
    loaded: z.array(z.string()),
    events: z.array(
      z.object({ name: z.string(), cause: z.string(), removed: z.boolean() }),
    ),
    removedKeys: z.array(z.string()),
  }),
});
type LoadReport = z.infer<typeof loadReportSchema>["result"];

function electronBinary(): string {
  const requireFromDesktop = createRequire(
    path.join(DESKTOP_ROOT, "package.json"),
  );
  const helpers: unknown = requireFromDesktop(
    "./scripts/dev/electron-binary.cjs",
  );
  const defaultBinary: unknown = requireFromDesktop("electron");
  if (
    typeof helpers !== "object" ||
    helpers === null ||
    !("prepareElectronBinary" in helpers) ||
    typeof helpers.prepareElectronBinary !== "function" ||
    typeof defaultBinary !== "string"
  ) {
    throw new Error("the desktop package's Electron binary is unavailable");
  }
  const prepared: unknown = helpers.prepareElectronBinary(
    defaultBinary,
    DESKTOP_ROOT,
    "Traycer Cookie First Load Test",
  );
  if (typeof prepared !== "string") {
    throw new Error("prepareElectronBinary returned no binary path");
  }
  return prepared;
}

/** Bundles the real observer for Electron's main process, as the app's own main bundle does. */
async function bundleObserver(outfile: string): Promise<void> {
  await build({
    stdin: {
      contents: `export { BrowserCookieChangeObserver } from ${JSON.stringify(OBSERVER_MODULE)};`,
      resolveDir: DESKTOP_ROOT,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    target: "node20",
    format: "cjs",
    tsconfig: path.join(DESKTOP_ROOT, "tsconfig.main.json"),
    external: ["electron", "*.node", "font-list"],
    alias: { "jsonc-parser": "jsonc-parser/lib/esm/main.js" },
    logLevel: "silent",
    outfile,
  });
}

/** Runs one phase of the app to completion and returns the one result line it prints. */
async function runApp(
  workDir: string,
  phase: "write" | "load",
  bundlePath: string,
): Promise<unknown> {
  const executable = electronBinary();
  const electronEnv = { ...process.env };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  const electronArgs = [
    "--no-sandbox",
    `--user-data-dir=${path.join(workDir, "profile")}`,
    ELECTRON_APP_DIR,
    phase,
    bundlePath,
  ];
  // `scripts/test-worker-environment.ts` strips DISPLAY from every test, so on
  // Linux the app always runs under xvfb-run.
  const onLinux = process.platform === "linux";
  const child = spawn(
    onLinux ? "xvfb-run" : executable,
    onLinux
      ? [
          "--auto-servernum",
          "--server-args=-screen 0 1280x1024x24",
          executable,
          ...electronArgs,
        ]
      : electronArgs,
    {
      cwd: DESKTOP_ROOT,
      env: electronEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const deadline = setTimeout(() => {
        reject(
          new Error(
            `the Electron app gave no ${phase} result within ${String(APP_DEADLINE_MS)} ms:\n${stderr}`,
          ),
        );
      }, APP_DEADLINE_MS);
      child.once("error", (error) => {
        clearTimeout(deadline);
        reject(
          onLinux && "code" in error && error.code === "ENOENT"
            ? new Error(
                "xvfb-run is not installed: on Linux this test runs Electron under it",
              )
            : error,
        );
      });
      child.once("close", (code) => {
        clearTimeout(deadline);
        resolve(code);
      });
    });
    const line = stdout
      .split("\n")
      .find((candidate) => candidate.startsWith('{"result"'));
    if (exitCode !== 0 || line === undefined) {
      throw new Error(
        `the Electron app's ${phase} run exited with ${String(exitCode)} and no result:\n${stderr}`,
      );
    }
    const parsed: unknown = JSON.parse(line);
    return parsed;
  } finally {
    if (child.pid !== undefined && child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // The process group already exited.
      }
    }
  }
}

describe("a persisted partition's first load under the installed Electron", () => {
  let workDir: string;
  let report: LoadReport;

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "traycer-cookie-first-load-"));
    const bundlePath = path.join(workDir, "observer-bundle.cjs");
    await bundleObserver(bundlePath);
    const written = writeReportSchema.parse(
      await runApp(workDir, "write", bundlePath),
    ).result;
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.max(0, written.expiresAtMs - Date.now()) + EXPIRY_MARGIN_MS,
      ),
    );
    report = loadReportSchema.parse(
      await runApp(workDir, "load", bundlePath),
    ).result;
  }, RUN_TIMEOUT_MS);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("sweeps the cookie that expired on disk at load, under a housekeeping cause", () => {
    expect(report.loaded).toEqual(["kept"]);
    const staleRemovals = report.events.filter(
      (event) => event.name === "stale" && event.removed,
    );
    expect(staleRemovals.length).toBeGreaterThan(0);
    for (const removal of staleRemovals) {
      expect(["expired", "evicted"]).toContain(removal.cause);
    }
  });

  it("sends no removal for that sweep, and does send a page's sign-out straight after the load", () => {
    expect(report.removedKeys).toEqual(["kept"]);
  });
});
