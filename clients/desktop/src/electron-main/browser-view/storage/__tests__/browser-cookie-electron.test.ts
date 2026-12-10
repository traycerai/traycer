// @vitest-environment node
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { build } from "esbuild";
import { browserCookieValueDigest } from "@traycer/protocol/host/browser/cookie-value-digest";
import { matchesDomainFilter } from "./cookie-jar-fixture";

// The jar behaviours the cookie code is written against, pinned on the
// installed Electron, with the real code bundled into an app's main process.
//
// A cookie observer takes no startup window: what keeps a persisted jar's
// first-load cleanup out of `removedKeys` is only the cause Chromium labels it
// with. The first run writes a cookie that expires on disk; the second loads
// the store with the real observer attached, configured as RemoteNetworks
// configures it. An Electron bump that fails this means rechecking the
// observer's removal filter against CookieMonster's `kChangeCauseMapping`, not
// updating the expected cause.
//
// `cookies.get({ domain })` and `cookies.remove(url, name)` are as narrow as
// one request to one host, which `cookie-jar-fixture.ts` models for every jar
// fake. A site's own reads and clears have to reach the hosts under it.
//
// A session cookie leaves the jar without an event at a restart: none when its
// tab is torn down or the app quits, and none at launch, where Chromium does
// not load it. So a session cookie's removal that does reach the observer is a
// page's or the site's act, and the observer names it like any other.

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const ELECTRON_APP_DIR = path.join(import.meta.dirname, "cookie-electron-app");
const STORAGE_DIR = path.join(
  DESKTOP_ROOT,
  "src/electron-main/browser-view/storage",
);
const RUN_TIMEOUT_MS = 90_000;
/** Per run, inside `RUN_TIMEOUT_MS` for both, so a stalled app is killed before the hook gives up. */
const APP_DEADLINE_MS = 30_000;
/** Past `stale`'s expiry before the second run starts. */
const EXPIRY_MARGIN_MS = 500;

const writeReportSchema = z.object({
  result: z.object({ expiresAtMs: z.number() }),
});
const jarEventSchema = z.object({
  name: z.string(),
  cause: z.string(),
  removed: z.boolean(),
});
const loadReportSchema = z.object({
  result: z.object({
    loaded: z.array(z.string()),
    events: z.array(jarEventSchema),
    removedKeys: z.array(z.string()),
  }),
});
type LoadReport = z.infer<typeof loadReportSchema>["result"];
const siteClearReportSchema = z.object({
  result: z.object({
    jar: z.array(z.object({ name: z.string(), domain: z.string() })),
    filtered: z.record(z.string(), z.array(z.string())),
    slices: z.array(
      z.object({
        cookies: z.array(z.string()),
        removedKeys: z.array(z.string()),
      }),
    ),
    afterClear: z.array(z.string()),
    afterRemove: z.array(z.string()),
  }),
});
type SiteClearReport = z.infer<typeof siteClearReportSchema>["result"];
const sessionQuitReportSchema = z.object({
  result: z.object({
    signedIn: z.array(z.string()),
    afterSignIn: z.array(jarEventSchema),
    removedKeys: z.array(z.string()),
  }),
});
type SessionQuitReport = z.infer<typeof sessionQuitReportSchema>["result"];
const sessionLaunchReportSchema = z.object({
  result: z.object({
    jar: z.array(z.string()),
    events: z.array(jarEventSchema),
    removedKeys: z.array(z.string()),
  }),
});
type SessionLaunchReport = z.infer<typeof sessionLaunchReportSchema>["result"];
const sessionSignoutReportSchema = z.object({
  result: z.object({
    removals: z.array(jarEventSchema),
    slices: z.array(
      z.object({
        cookies: z.array(z.string()),
        removedKeys: z.array(
          z.object({ name: z.string(), valueDigest: z.string().nullable() }),
        ),
        sessionCookieRemovals: z.array(z.string()),
      }),
    ),
  }),
});
type SessionSignoutReport = z.infer<
  typeof sessionSignoutReportSchema
>["result"];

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
    "Traycer Cookie Electron Test",
  );
  if (typeof prepared !== "string") {
    throw new Error("prepareElectronBinary returned no binary path");
  }
  return prepared;
}

/**
 * Bundles the real cookie code for Electron's main process, as the app's own
 * main bundle does, with its timers held (`held-timers.mjs`).
 */
async function bundleCookieCode(outfile: string): Promise<void> {
  await build({
    stdin: {
      contents: [
        `export { BrowserCookieChangeObserver } from ${JSON.stringify(path.join(STORAGE_DIR, "browser-cookie-change-observer.ts"))};`,
        `export { clearBrowserSite } from ${JSON.stringify(path.join(STORAGE_DIR, "browser-storage-state.ts"))};`,
      ].join("\n"),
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
    inject: [path.join(ELECTRON_APP_DIR, "held-timers.mjs")],
    logLevel: "silent",
    outfile,
  });
}

/** Runs one phase of the app to completion and returns the one result line it prints. */
async function runApp(
  workDir: string,
  phase:
    | "write"
    | "load"
    | "site-clear"
    | "session-quit"
    | "session-launch"
    | "session-signout",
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
    const bundlePath = path.join(workDir, "cookie-bundle.cjs");
    await bundleCookieCode(bundlePath);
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

describe("one site's cookies in a jar of the installed Electron", () => {
  let workDir: string;
  let report: SiteClearReport;

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "traycer-cookie-site-clear-"));
    const bundlePath = path.join(workDir, "cookie-bundle.cjs");
    await bundleCookieCode(bundlePath);
    report = siteClearReportSchema.parse(
      await runApp(workDir, "site-clear", bundlePath),
    ).result;
  }, RUN_TIMEOUT_MS);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("answers `get({ domain })` with what one request to that host carries, as the jar fakes do", () => {
    for (const [filter, answered] of Object.entries(report.filtered)) {
      const modelled = report.jar
        .filter((cookie) => matchesDomainFilter(cookie.domain, filter))
        .map((cookie) => cookie.name)
        .sort();
      expect(answered, filter).toEqual(modelled);
    }
  });

  it("removes by `{ url, name }` what one request to that host carries, as the jar fakes do", () => {
    expect(report.afterRemove).toEqual(
      [
        "site.test",
        ".site.test",
        "www.site.test",
        ".www.site.test",
        "a.www.site.test",
      ]
        .filter((domain) => !matchesDomainFilter(domain, "www.site.test"))
        .sort(),
    );
  });

  it("sends a site's delta with its subdomains' cookies, and no removal for a cookie set again", () => {
    expect(report.slices).toEqual([
      {
        cookies: [
          "apex_domain",
          "apex_host_only",
          "deep_host_only",
          "www_domain",
          "www_host_only",
          "www_signin",
        ],
        removedKeys: [],
      },
    ]);
  });

  it("clears every cookie of a site, its subdomains' included, and nothing outside it", () => {
    expect(report.afterClear).toEqual(["lookalike", "unrelated"]);
  });
});

describe("a session cookie across a restart of the installed Electron", () => {
  let workDir: string;
  let quit: SessionQuitReport;
  let launch: SessionLaunchReport;

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "traycer-cookie-restart-"));
    const bundlePath = path.join(workDir, "cookie-bundle.cjs");
    await bundleCookieCode(bundlePath);
    quit = sessionQuitReportSchema.parse(
      await runApp(workDir, "session-quit", bundlePath),
    ).result;
    launch = sessionLaunchReportSchema.parse(
      await runApp(workDir, "session-launch", bundlePath),
    ).result;
  }, RUN_TIMEOUT_MS);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("sends no event for a session cookie when its tab is torn down or the app quits", () => {
    expect(quit.signedIn).toEqual(["local_persist", "local_session"]);
    expect(quit.afterSignIn).toEqual([]);
    expect(quit.removedKeys).toEqual([]);
  });

  it("leaves the session cookie out at the next launch without an event, so the observer names no removal", () => {
    expect(launch.jar).toEqual(["local_persist"]);
    expect(launch.events).toEqual([]);
    expect(launch.removedKeys).toEqual([]);
  });
});

describe("a site's sign-out of a home-seeded session in the installed Electron", () => {
  let workDir: string;
  let report: SessionSignoutReport;

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "traycer-cookie-signout-"));
    const bundlePath = path.join(workDir, "cookie-bundle.cjs");
    await bundleCookieCode(bundlePath);
    report = sessionSignoutReportSchema.parse(
      await runApp(workDir, "session-signout", bundlePath),
    ).result;
  }, RUN_TIMEOUT_MS);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("expires both cookies with a `Set-Cookie` the jar labels `expired-overwrite`", () => {
    expect(report.removals).toEqual([
      { name: "local_persist", cause: "expired-overwrite", removed: true },
      { name: "local_session", cause: "expired-overwrite", removed: true },
    ]);
  });

  it("names both removals in one delta, each with the digest of the value the jar held, and says which ended the session cookie", () => {
    expect(report.slices).toEqual([
      {
        cookies: [],
        removedKeys: [
          {
            name: "local_persist",
            valueDigest: browserCookieValueDigest("owner"),
          },
          {
            name: "local_session",
            valueDigest: browserCookieValueDigest("sess-5005"),
          },
        ],
        sessionCookieRemovals: ["local_session"],
      },
    ]);
  });
});
