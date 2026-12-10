import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { hostTeamInstallTokenPath } from "../../store/paths";

// A team install cancelled while it awaits between the stage and the commit
// must clear its staged token and then end the process BY the signal, through
// the real runner and the real signal handlers. A signal ending the process
// is only observable from a parent, so this is a real subprocess, under node
// (the released CLI is a Node SEA) with the worker bundled by esbuild.

const WORKER_SOURCE = join(
  import.meta.dirname,
  "fixtures",
  "cancelled-staged-run-worker.ts",
);
const SPAWN_TIMEOUT_MS = 30_000;

let bundleDir = "";
let workerBundle = "";

beforeAll(async () => {
  bundleDir = await mkdtemp(join(tmpdir(), "cancelled-staged-run-"));
  workerBundle = join(bundleDir, "cancelled-staged-run-worker.mjs");
  await build({
    entryPoints: [WORKER_SOURCE],
    outfile: workerBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
    logLevel: "silent",
  });
}, SPAWN_TIMEOUT_MS);

afterAll(async () => {
  if (bundleDir.length > 0) {
    await rm(bundleDir, { recursive: true, force: true });
  }
});

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function stopOnTestEnd(child: ChildProcess): void {
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  });
}

describe("a staged team install cancelled by a signal", () => {
  it.skipIf(process.platform === "win32")(
    "clears the stage and ends the process by the signal with no envelope or error line",
    async () => {
      const home = await mkdtemp(join(tmpdir(), "cancelled-staged-home-"));
      onTestFinished(() => rm(home, { recursive: true, force: true }));
      const env = { ...process.env, HOME: home, USERPROFILE: home };
      const child = spawn(process.execPath, [workerBundle], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      stopOnTestEnd(child);

      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (text: string) => {
        stdout += text;
      });
      const staged = Promise.withResolvers<void>();
      child.stderr.on("data", (text: string) => {
        stderr += text;
        if (stderr.includes("staged\n")) staged.resolve();
      });
      child.once("exit", () => staged.resolve());
      await staged.promise;
      expect(stderr).toContain("staged\n");

      const savedHome = process.env.HOME;
      const savedUserProfile = process.env.USERPROFILE;
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      let tokenPath: string;
      try {
        tokenPath = hostTeamInstallTokenPath("production");
      } finally {
        if (savedHome === undefined) delete process.env.HOME;
        else process.env.HOME = savedHome;
        if (savedUserProfile === undefined) delete process.env.USERPROFILE;
        else process.env.USERPROFILE = savedUserProfile;
      }
      expect(tokenPath.startsWith(home)).toBe(true);
      expect(await exists(tokenPath)).toBe(true);

      const exited = once(child, "close");
      child.kill("SIGINT");
      const [code, signal] = await exited;

      expect(signal).toBe("SIGINT");
      expect(code).toBeNull();
      expect(await exists(tokenPath)).toBe(false);
      expect(stdout).toBe("");
      expect(stderr).not.toContain("error:");
      expect(stderr).not.toContain("exit stalled");
    },
    SPAWN_TIMEOUT_MS,
  );
});
