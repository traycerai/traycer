// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { DESKTOP_ROOT, runElectronApp } from "./electron-app-runner";

// WebRTC closure rests on Electron behaviour that no fake shows: that Chromium
// reads the experimental `Connection-Allowlist` header, and that the preloads
// reach the pages they are meant for. So the real closure, session and guest
// birth are bundled for Electron and driven by
// `web-rtc-closure-electron-app/main.cjs`: the same tabs in a session left open
// and in a closed one, behind a proxy that records each CONNECT it is asked for.

const ELECTRON_APP_DIR = path.join(
  import.meta.dirname,
  "web-rtc-closure-electron-app",
);
const BROWSER_VIEW_DIR = path.join(
  DESKTOP_ROOT,
  "src/electron-main/browser-view",
);
const RUN_TIMEOUT_MS = 90_000;
/** Inside `RUN_TIMEOUT_MS`, so a stalled app is killed before the hook gives up. */
const APP_DEADLINE_MS = 75_000;

const caseSchema = z.object({
  said: z.string().nullable(),
  connected: z.boolean(),
});
const sessionSchema = z.object({
  prerenderedAsks: z.array(z.string()),
  routedFrom: z.string().nullable(),
  pages: z.record(z.string(), caseSchema),
  headerAlone: z.record(z.string(), caseSchema),
});
const reportSchema = z.object({
  result: z.object({ open: sessionSchema, closed: sessionSchema }),
});
type Report = z.infer<typeof reportSchema>["result"];

const bundleConfigSchema = z.object({
  buildDesktopBundle: z.custom<
    (input: {
      readonly entry: string;
      readonly outfile: string;
      readonly plugins: readonly never[];
    }) => Promise<void>
  >((value) => typeof value === "function"),
  desktopBundles: z.array(z.object({ entry: z.string(), output: z.string() })),
});

/**
 * Bundles as the app is built: the main bundle finds the preloads at
 * `../preload`, under the names the app's own bundle list gives them.
 */
async function bundleApp(outDir: string): Promise<void> {
  const requireFromDesktop = createRequire(
    path.join(DESKTOP_ROOT, "package.json"),
  );
  const { buildDesktopBundle, desktopBundles } = bundleConfigSchema.parse(
    requireFromDesktop("./scripts/main-bundle-config.cjs"),
  );
  const entry = path.join(outDir, "entry.ts");
  const exported = [
    ["closeWebRtc", "web-rtc-closure"],
    ["ensureBrowserViewSessionForPartition", "browser-session"],
    ["installWebviewAttachGuards, mintAttachmentGrant", "webview-guest-birth"],
  ];
  await writeFile(
    entry,
    exported
      .map(
        ([names, module]) =>
          `export { ${names} } from ${JSON.stringify(path.join(BROWSER_VIEW_DIR, module))};`,
      )
      .join("\n"),
  );
  await buildDesktopBundle({
    entry,
    outfile: path.join(outDir, "main", "index.js"),
    plugins: [],
  });
  await Promise.all(
    desktopBundles
      .filter((bundle) => bundle.output.startsWith("preload/"))
      .filter((bundle) => /guest-prompt|web-rtc/.test(bundle.output))
      .map((bundle) =>
        buildDesktopBundle({
          entry: path.join(DESKTOP_ROOT, bundle.entry),
          outfile: path.join(outDir, bundle.output),
          plugins: [],
        }),
      ),
  );
}

async function runApp(workDir: string): Promise<Report> {
  await bundleApp(workDir);
  const parsed = await runElectronApp({
    appDir: ELECTRON_APP_DIR,
    args: [workDir],
    profileDir: path.join(workDir, "profile"),
    displayName: "Traycer WebRTC Closure Test",
    deadlineMs: APP_DEADLINE_MS,
    label: null,
  });
  return reportSchema.parse(parsed).result;
}

const PRESENT = { said: "present", connected: true };

describe("WebRTC closure in real Electron tabs", () => {
  let workDir: string;
  let report: Report;

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "traycer-web-rtc-"));
    report = await runApp(workDir);
  }, RUN_TIMEOUT_MS);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it.each([
    ["the tab's own page", "top"],
    ["an embedded page", "frame"],
    ["an embedded page of another site", "crossframe"],
    ["a blank frame reached by contentWindow", "blank"],
    ["a blank frame reached by contentDocument", "blankdocument"],
    ["a popup", "popup"],
    ["a page a service worker made", "worker"],
    ["a page a service worker's static route covers", "staticroute"],
    ["a page a service worker's redirect leads to", "redirect"],
    ["a page Chromium was asked to prerender, visited", "prerender"],
  ])("takes WebRTC out of %s", (_name, page) => {
    expect(report.open.pages[page]).toEqual(PRESENT);
    expect(report.closed.pages[page]).toEqual({
      said: "absent",
      connected: false,
    });
  });

  // An isolated world keeps the constructor: only the page's policy is left.
  it.each([
    ["the tab's own page", "top"],
    ["a page a service worker made", "worker"],
    ["a page a service worker's static route covers", "staticroute"],
    ["a page Chromium was asked to prerender, visited", "prerender"],
  ])("refuses the servers %s names by its policy alone", (_name, page) => {
    expect(report.open.headerAlone[page]).toEqual(PRESENT);
    expect(report.closed.headerAlone[page]).toEqual({
      said: "present",
      connected: false,
    });
  });

  // A cached response would come without the policy.
  it("loads a page from the network instead of by a static route", () => {
    expect(report.open.routedFrom).toBe("cache");
    expect(report.closed.routedFrom).toBe("network");
  });

  // Refused when fetched ahead, so the visit loads the page with its headers.
  it("loads a page afresh instead of using one fetched ahead", () => {
    expect(report.open.prerenderedAsks).toEqual(["prefetch;prerender"]);
    expect(report.closed.prerenderedAsks).toEqual(["none"]);
  });
});
