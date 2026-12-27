import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@playwright/test";

/**
 * The GUI's real-browser regressions, `browser-tests/**\/*.spec.ts`: claims
 * jsdom cannot decide - layout, painted pixels and real input dispatch -
 * checked against the fixture pages in `src/__tests__/browser/`, which one
 * shared Vite dev server serves (`vite.browser-tests.config.ts`).
 *
 * CI runs them in `.github/workflows/browser-regressions.yml`, sharded across
 * parallel jobs, whenever a change touches what they depend on; its
 * `browser regressions` job is a required check on `main`. Locally:
 *
 *   bun run test:browser                                  # every spec
 *   bun run test:browser browser-tests/hover-card.spec.ts # one file
 *
 * The browser is the machine's own Google Chrome (`channel: "chrome"`), so
 * nothing downloads one. Set CHROME_BIN to run another Chrome build instead.
 */

const GUI_APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
// BROWSER_TESTS_PORT lets two local runs (two worktrees, two agents) keep
// their own servers; each gets its own Vite cache too, see the Vite config.
const PORT = Number(process.env.BROWSER_TESTS_PORT ?? "4178");
const BASE_URL = `http://127.0.0.1:${String(PORT)}`;
const isCi = process.env.CI !== undefined;
const chromeBin = process.env.CHROME_BIN;
// CI serves the fixture pages bundled (`build` in the Vite config says why);
// a local run keeps the dev server, so an edit needs no rebuild.
const bundled = process.env.BROWSER_TESTS_BUNDLE !== undefined;

/** Vite's CLI, run under Node exactly as the app's own dev server is. */
function viteBin(): string {
  const requireFromHere = createRequire(import.meta.url);
  const manifestPath = requireFromHere.resolve("vite/package.json");
  const manifest = requireFromHere(manifestPath) as {
    readonly bin: Readonly<Record<string, string>>;
  };
  return path.resolve(path.dirname(manifestPath), manifest.bin.vite);
}

function serverCommand(): string {
  const vite = `node ${JSON.stringify(viteBin())}`;
  const config = "--config vite.browser-tests.config.ts";
  const listen = `--host 127.0.0.1 --port ${String(PORT)} --strictPort`;
  return bundled
    ? `${vite} build ${config} --mode development --logLevel warn && ${vite} preview ${config} --mode development ${listen}`
    : `${vite} ${config} ${listen}`;
}

export default defineConfig({
  testDir: "./browser-tests",
  testMatch: "**/*.spec.ts",
  // Test by test, across workers and shards; a group sharing one page opts
  // out with `mode: "default"`, so it boots once (browser-tests/README.md).
  fullyParallel: true,
  forbidOnly: isCi,
  // No retry: a test passes on its first attempt, and one that needs a second
  // is a defect at its cause, never absorbed by a re-run.
  retries: 0,
  // A page's rendering is most of a 4 vCPU runner's work. Measured on one commit
  // in November 2026, test time / slowest shard: two workers 3,555 s / 4.8 min,
  // three 4,070 s / 3.7 min, four 5,593 s / 4.2 min. Three needed a retry in two
  // of three runs and pushed tests past the budget; two needed none in three.
  workers: 2,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  // The JSON report is what the per-test budget and the shard timings read
  // (`scripts/browser-test-budget.ts`, `scripts/browser-test-timings.ts`).
  // The last one prints the first test on each worker step by step, since a
  // slow browser start lands there (`support/first-test-timing-reporter.ts`).
  reporter: isCi
    ? [
        ["github"],
        ["list"],
        ["html", { open: "never" }],
        ["json", { outputFile: "test-results.json" }],
        ["./browser-tests/support/first-test-timing-reporter.ts"],
      ]
    : [["list"]],
  // Pays a machine's first browser start and page load before any test's
  // budget begins, and prints both times.
  globalSetup: "./browser-tests/support/warm-up.ts",
  use: {
    baseURL: BASE_URL,
    ...(chromeBin === undefined
      ? { channel: "chrome" }
      : { launchOptions: { executablePath: chromeBin } }),
    headless: true,
    // A heavy fixture's load takes seconds. One that never fires its load
    // event (the old CDP drivers saw this on CI runners) fails here, rather
    // than spending the whole test timeout.
    navigationTimeout: 60_000,
    // Recording a trace for every test added a third to CI's test time and put
    // three tests over the budget (November 2026), so CI keeps a screenshot of
    // each red test instead, in the report the workflow uploads for a red
    // shard. Locally a red test keeps its trace.
    trace: isCi ? "off" : "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: serverCommand(),
    cwd: GUI_APP_ROOT,
    env: {
      BROWSER_TESTS_PORT: String(PORT),
      ...(bundled ? { NODE_ENV: "development" } : {}),
    },
    url: `${BASE_URL}/src/__tests__/browser/quit-intercept-cancel.html`,
    reuseExistingServer: !isCi,
    // The bundled server compiles all fixture entries before listening.
    // Leave test, assertion and browser budget limits unchanged.
    timeout: bundled ? 300_000 : 120_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
