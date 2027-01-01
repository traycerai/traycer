// @vitest-environment node
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

interface CliSourceArgs {
  entry: string;
  outfile: string;
  defines: Record<string, string>;
  sourcemap: boolean;
  plugins: ReadonlyArray<object>;
}

const require = createRequire(import.meta.url);
const bundler: unknown = require("../../scripts/cli-sea-bundle.cjs");

function isBundler(
  value: unknown,
): value is { bundleCliSource: (args: CliSourceArgs) => Promise<void> } {
  return (
    typeof value === "object" &&
    value !== null &&
    "bundleCliSource" in value &&
    typeof value.bundleCliSource === "function"
  );
}

if (!isBundler(bundler)) {
  throw new Error("cli-sea-bundle.cjs has an unexpected export shape");
}
const { bundleCliSource } = bundler;

const run = promisify(execFile);
const SENTRY_MODULE = join(__dirname, "..", "sentry.ts");
// Under the project, where the probe finds the CLI's own `@sentry/node`.
const distSea = join(__dirname, "..", "..", "dist-sea");
mkdirSync(distSea, { recursive: true });
const tempDir = mkdtempSync(join(distSea, "sentry-thread-test-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/**
 * Names the threads of its own process through Node's inspector, first with
 * the CLI's Sentry started and then with a module hook registered, which is
 * what starts that thread. The second list proves that the first would have
 * named it.
 */
const PROBE = `
import { Session } from "node:inspector";
import { register } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import * as Sentry from "@sentry/node";
import ${JSON.stringify(SENTRY_MODULE)};

const threads: string[] = [];
const session = new Session();
session.connect();
session.on("NodeWorker.attachedToWorker", (message) => {
  threads.push(message.params.workerInfo.url);
});
session.post("NodeWorker.enable", { waitForDebuggerOnStart: false });
void (async () => {
  await sleep(500);
  const withSentry = [...threads];
  register("data:text/javascript,");
  while (threads.length === 0) await sleep(10);
  const started = Sentry.getClient() !== undefined;
  console.log(JSON.stringify({ started, withSentry, withHook: threads }));
  process.exit(0);
})();
`;

describe("the packaged CLI's Sentry", () => {
  it("starts without a thread of its own", async () => {
    const entry = join(tempDir, "probe.ts");
    const outfile = join(tempDir, "probe.cjs");
    writeFileSync(entry, PROBE);
    await bundleCliSource({
      entry,
      outfile,
      defines: {
        "process.env.TRAYCER_CLI_SENTRY_DSN": JSON.stringify(
          "https://public@sentry.invalid/1",
        ),
      },
      sourcemap: false,
      plugins: [],
    });

    const { stdout } = await run(process.execPath, [outfile], {
      env: {
        ...process.env,
        HOME: tempDir, // home-use HOME child Sentry thread probe
        USERPROFILE: tempDir, // home-use USERPROFILE child Sentry thread probe
      },
      timeout: 60_000,
    });

    expect(JSON.parse(stdout)).toEqual({
      started: true,
      withSentry: [],
      withHook: ["node:internal/modules/esm/worker"],
    });
  }, 120_000);
});
