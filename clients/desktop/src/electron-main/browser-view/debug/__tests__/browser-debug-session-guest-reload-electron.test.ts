// @vitest-environment node
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { build } from "esbuild";

// A curated `cdpReload` on a `<webview>` guest must reload the guest. Sent as
// CDP `Page.reload` it reloads the outermost page around the guest, which is
// the app window. And on a page a form POST produced, Electron cancels a reload,
// so the guest has to visit that address afresh instead. Only a real Electron
// window with a real guest can show either, so the real `BrowserDebugSession`
// is bundled for Electron's main process and driven by
// `guest-reload-electron-app/main.cjs`, which reports what each document did.

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const ELECTRON_APP_DIR = path.join(
  import.meta.dirname,
  "guest-reload-electron-app",
);
const SESSION_MODULE = path.join(
  DESKTOP_ROOT,
  "src/electron-main/browser-view/debug/browser-debug-session.ts",
);
const RUN_TIMEOUT_MS = 90_000;
/** Inside `RUN_TIMEOUT_MS`, so a stalled app is killed before the hook gives up. */
const APP_DEADLINE_MS = 75_000;

const stepSchema = z.object({
  result: z.object({ kind: z.string(), ok: z.boolean() }),
  urlBefore: z.string(),
  urlAfter: z.string(),
  markerBefore: z.string(),
  markerAfter: z.string(),
});
const entrySchema = z.object({ entries: z.number(), current: z.string() });
const formStepSchema = z.object({
  requests: z.array(z.string()),
  before: entrySchema,
  after: entrySchema,
});
const scrolledStepSchema = formStepSchema.extend({ scrollY: z.number() });
const backWithForwardSchema = formStepSchema.extend({
  forwardUrl: z.string(),
  canGoForwardAfterReload: z.boolean(),
});
const reportSchema = z.object({
  result: z.object({
    origin: z.string(),
    steps: z.object({
      reload: stepSchema,
      reloadIgnoringCache: stepSchema,
      navigate: stepSchema,
      back: stepSchema,
    }),
    formSteps: z.object({
      reload: formStepSchema,
      hardReload: formStepSchema,
      fragmentAction: formStepSchema,
      anchor: formStepSchema,
      pushState: formStepSchema,
      replaceState: formStepSchema,
      redirect303: formStepSchema,
      linkAfterSubmit: formStepSchema,
      backWithForward: backWithForwardSchema,
      iframeForm: formStepSchema,
      getFormHardReload: scrolledStepSchema,
      stillLoading: formStepSchema,
      curatedReload: formStepSchema,
    }),
    host: z.object({ markerBefore: z.string(), markerAfter: z.string() }),
    hostNavigations: z.number(),
  }),
});
type Report = z.infer<typeof reportSchema>["result"];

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
    "Traycer Guest Reload Test",
  );
  if (typeof prepared !== "string") {
    throw new Error("prepareElectronBinary returned no binary path");
  }
  return prepared;
}

/** Bundles the real session for Electron's main process, as the app's own main bundle does. */
async function bundleSession(outfile: string): Promise<void> {
  await build({
    stdin: {
      contents: `export { BrowserDebugSession } from ${JSON.stringify(SESSION_MODULE)};`,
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

/** Runs the app to completion and returns the one result line it prints. */
async function runApp(workDir: string): Promise<Report> {
  const bundlePath = path.join(workDir, "session-bundle.cjs");
  await bundleSession(bundlePath);
  const executable = electronBinary();
  const electronEnv = { ...process.env };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  const electronArgs = [
    "--no-sandbox",
    `--user-data-dir=${path.join(workDir, "profile")}`,
    ELECTRON_APP_DIR,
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
    // Its own deadline: a stalled app must still reach the `finally` that
    // kills its process group.
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const deadline = setTimeout(() => {
        reject(
          new Error(
            `the Electron app gave no result within ${String(APP_DEADLINE_MS)} ms:\n${stderr}`,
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
        `the Electron app exited with ${String(exitCode)} and no result:\n${stderr}`,
      );
    }
    return reportSchema.parse(JSON.parse(line)).result;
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

describe("reload and navigation of a real <webview> guest", () => {
  let workDir: string;
  let report: Report;

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "traycer-guest-reload-"));
    report = await runApp(workDir);
  }, RUN_TIMEOUT_MS);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("reloads the guest into a new document at the same URL", () => {
    const { reload } = report.steps;
    expect(reload.result).toEqual({ kind: "cdpReload", ok: true });
    expect(reload.urlAfter).toBe(`${report.origin}/a`);
    expect(reload.urlAfter).toBe(reload.urlBefore);
    expect(reload.markerAfter).not.toBe(reload.markerBefore);
  });

  it("reloads the guest the same way when asked to ignore the cache", () => {
    const { reloadIgnoringCache } = report.steps;
    expect(reloadIgnoringCache.result).toEqual({ kind: "cdpReload", ok: true });
    expect(reloadIgnoringCache.urlAfter).toBe(reloadIgnoringCache.urlBefore);
    expect(reloadIgnoringCache.markerAfter).not.toBe(
      reloadIgnoringCache.markerBefore,
    );
  });

  it("navigates the guest to a page and back to the first entry", () => {
    expect(report.steps.navigate.urlAfter).toBe(`${report.origin}/b`);
    expect(report.steps.back.result).toEqual({
      kind: "cdpNavigateToHistoryEntry",
      ok: true,
    });
    expect(report.steps.back.urlAfter).toBe(`${report.origin}/a`);
  });

  // A fresh visit leaves a `link` entry, and Chrome's own reload a `reload`
  // one. `/asset.js` is cached, so only a cache-bypassing reload asks again.
  it.each([
    ["reload", "form_submit /result", "GET /result", "link /result"],
    ["hardReload", "form_submit /result", "GET /result", "link /result"],
    ["curatedReload", "form_submit /result", "GET /result", "link /result"],
    [
      "fragmentAction",
      "form_submit /result#top",
      "GET /result",
      "link /result",
    ],
    ["anchor", "link /result#a", "GET /result", "link /result"],
    ["pushState", "link /other", "GET /other", "reload /other"],
    ["replaceState", "form_submit /other", "GET /other", "link /other"],
    ["redirect303", "form_submit /done", "GET /done", "link /done"],
    [
      "getFormHardReload",
      "form_submit /search?",
      "GET /search?",
      "link /search?",
    ],
    ["stillLoading", "form_submit /slow?", "GET /slow?", "link /slow?"],
  ] as const)(
    "reloads a form's result page with one GET and no new history entry (%s)",
    (step, from, sent, to) => {
      const { requests, before, after } = report.formSteps[step];
      expect(before.current).toBe(from);
      expect(requests).toEqual([sent]);
      expect(after).toEqual({ entries: before.entries, current: to });
    },
  );

  it("opens a form's result page at its top, not where it was scrolled", () => {
    expect(report.formSteps.getFormHardReload.scrollY).toBe(0);
  });

  it("bypasses cache on a hard reload after a plain link back to the same URL", () => {
    const { requests, before, after } = report.formSteps.linkAfterSubmit;
    expect(before.current).toBe("link /result");
    expect(requests).toEqual(["GET /result", "GET /asset.js"]);
    expect(after).toEqual({
      entries: before.entries,
      current: "reload /result",
    });
  });

  it("opens a POST page reached by Back fresh and keeps its forward entry", () => {
    const { requests, before, after, forwardUrl, canGoForwardAfterReload } =
      report.formSteps.backWithForward;
    expect(requests).toEqual(["GET /result"]);
    expect(after).toEqual({ entries: before.entries, current: "link /result" });
    expect(canGoForwardAfterReload).toBe(true);
    expect(forwardUrl).toBe("/other");
  });

  it("does not repost a form submitted inside an iframe when reloading the top page", () => {
    expect(report.formSteps.iframeForm.requests).not.toContain("POST /result");
    expect(report.formSteps.iframeForm.requests).toEqual([
      "GET /frame-host",
      "GET /form",
    ]);
  });

  it("leaves the app window's document and navigations alone through all of it", () => {
    expect(report.host.markerAfter).toBe(report.host.markerBefore);
    expect(report.hostNavigations).toBe(0);
  });
});
