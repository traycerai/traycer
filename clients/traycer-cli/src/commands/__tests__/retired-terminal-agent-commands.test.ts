import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const INDEX_PATH = fileURLToPath(new URL("../../index.ts", import.meta.url));
/** Longer than the monitor's 5 s parent check, shorter than the test timeout. */
const RUN_DEADLINE_MS = 20_000;
const homes: string[] = [];

async function createHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "traycer-retired-command-"));
  homes.push(home);
  return home;
}

afterEach(async () => {
  await Promise.all(
    homes.splice(0).map((home) => rm(home, { recursive: true, force: true })),
  );
});

function cliEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home, // home-use HOME child retired command CLI
    USERPROFILE: home, // home-use USERPROFILE child retired command CLI
  };
  delete env.TRAYCER_DATA_DIR;
  delete env.TRAYCER_AGENT_CLI_SURFACE;
  return env;
}

/**
 * Resolves once `pid` has a handler for SIGTERM, read from the caught-signal
 * mask in `/proc/<pid>/status`. Nothing else tells the test the command is
 * past startup: the retired monitor prints nothing. Bun catches no SIGTERM of
 * its own (Node does), so under `bun` the bit is the command's handler.
 */
async function sigtermHandled(pid: number, signal: AbortSignal): Promise<void> {
  const SIGTERM_BIT = 1n << 14n;
  while (!signal.aborted) {
    const status = await readFile(`/proc/${String(pid)}/status`, "utf8");
    const caught = /^SigCgt:\s*([0-9a-f]+)$/m.exec(status);
    if (caught !== null && (BigInt(`0x${caught[1]}`) & SIGTERM_BIT) !== 0n) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

interface CliRun {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Collects `child`'s output until it closes. Past the deadline it is killed
 * with SIGKILL, which the commands never exit 0 on, and the run rejects.
 */
function collect(child: ChildProcess, stop: AbortController): Promise<CliRun> {
  return new Promise((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    const deadline = setTimeout(() => {
      stop.abort();
      child.kill("SIGKILL");
      reject(
        new Error(`the command did not exit within ${RUN_DEADLINE_MS} ms`),
      );
    }, RUN_DEADLINE_MS);
    child.on("error", (error) => {
      clearTimeout(deadline);
      stop.abort();
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(deadline);
      stop.abort();
      resolve({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

function runCli(
  home: string,
  args: readonly string[],
  options: {
    readonly stdin: string | null;
    readonly terminate: NodeJS.Signals | null;
  },
): Promise<CliRun> {
  const child = spawn("bun", [INDEX_PATH, ...args], {
    cwd: home,
    env: cliEnv(home),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stop = new AbortController();
  const run = collect(child, stop);
  const terminate = options.terminate;
  if (terminate === null) {
    child.stdin?.end(options.stdin ?? undefined);
    return run;
  }
  // stdin stays open, so only the signal can end the command.
  const pid = child.pid;
  if (pid === undefined) return run;
  return Promise.all([
    run,
    sigtermHandled(pid, stop.signal).then(() => child.kill(terminate)),
  ]).then(([result]) => result);
}

const QUIET_EXIT: CliRun = { code: 0, signal: null, stdout: "", stderr: "" };

describe("retired terminal-agent command compatibility", () => {
  it.each([
    {
      label: "activity-from-hook",
      args: [
        "agent",
        "activity-from-hook",
        "--provider",
        "claude",
        "--event",
        "start",
      ],
    },
    {
      label: "turn-ended-from-hook",
      args: [
        "agent",
        "turn-ended-from-hook",
        "--provider",
        "codex",
        "--event",
        "stop",
        '{"event":"TurnComplete"}',
        "extra",
      ],
    },
    {
      label: "session-observed-from-hook",
      args: ["agent", "session-observed-from-hook", "--agent-id", "x"],
    },
    {
      label: "title-from-hook",
      args: ["agent", "title-from-hook", "--harness-session-id", "y"],
    },
    {
      label: "a hook given --help and --version",
      args: ["agent", "activity-from-hook", "--help", "--version", "--json"],
    },
  ])("$label exits quietly", async ({ args }) => {
    const home = await createHome();
    const result = await runCli(home, args, {
      stdin: '{"hook_event_name":"Stop"}',
      terminate: null,
    });

    expect(result).toEqual(QUIET_EXIT);
  });

  // The handler is found through `/proc`, which only Linux has.
  it.runIf(process.platform === "linux")(
    "monitor exits quietly on SIGTERM",
    async () => {
      const home = await createHome();
      const result = await runCli(home, ["monitor", "--agent-id", "a"], {
        stdin: null,
        terminate: "SIGTERM",
      });

      expect(result).toEqual(QUIET_EXIT);
    },
    RUN_DEADLINE_MS + 5_000,
  );

  it("monitor exits quietly when stdin closes", async () => {
    const home = await createHome();
    const result = await runCli(home, ["monitor", "--help"], {
      stdin: null,
      terminate: null,
    });

    expect(result).toEqual(QUIET_EXIT);
  });

  it("a leading --version prints the version instead of starting the monitor", async () => {
    const home = await createHome();
    const result = await runCli(home, ["--version", "monitor"], {
      stdin: null,
      terminate: null,
    });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).not.toBe("");
  });

  // A launcher that dies leaves the monitor's stdin open (the test holds it)
  // and nobody to signal it: only the parent check ends it.
  it.runIf(process.platform === "linux")(
    "monitor exits when the process that started it dies",
    async () => {
      const home = await createHome();
      const launcherScript = [
        'const { spawn } = require("node:child_process");',
        "const index = process.argv[process.argv.length - 1];",
        'const monitor = spawn("bun", [index, "monitor"], {',
        '  stdio: ["inherit", "inherit", "inherit"],',
        "});",
        "process.stdout.write(String(monitor.pid));",
        "monitor.unref();",
        "setInterval(() => {}, 60_000);",
      ].join("\n");
      const launcher = spawn("bun", ["-e", launcherScript, INDEX_PATH], {
        cwd: home,
        env: cliEnv(home),
        stdio: ["pipe", "pipe", "pipe"],
      });
      const stop = new AbortController();
      const deadline = setTimeout(() => stop.abort(), RUN_DEADLINE_MS);
      const launcherExited = new Promise<void>((resolve, reject) => {
        launcher.once("exit", () => resolve());
        stop.signal.addEventListener("abort", () =>
          reject(new Error("the launcher did not exit")),
        );
      });
      // A scenario that fails before awaiting it leaves no unhandled rejection.
      launcherExited.catch(() => undefined);
      let monitorPid: number | null = null;
      try {
        monitorPid = await new Promise<number>((resolve, reject) => {
          launcher.stdout.once("data", (chunk: Buffer) =>
            resolve(Number(chunk.toString("utf8"))),
          );
          launcher.once("error", reject);
          stop.signal.addEventListener("abort", () =>
            reject(new Error("the launcher never started the monitor")),
          );
        });
        await sigtermHandled(monitorPid, stop.signal);
        // `exit`, not `close`: the monitor still holds the launcher's stdio.
        launcher.kill("SIGKILL");
        await launcherExited;

        // The monitor is no longer a child of the test, so its exit is read
        // from `/proc`: the entry disappears once it has exited and been reaped.
        for (;;) {
          const status = await readFile(
            `/proc/${String(monitorPid)}/status`,
            "utf8",
          ).catch(() => null);
          if (status === null || /^State:\s*Z/m.test(status)) break;
          if (stop.signal.aborted) {
            throw new Error("the monitor outlived its launcher");
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } finally {
        clearTimeout(deadline);
        stop.abort();
        launcher.kill("SIGKILL");
        launcher.stdin.end();
        if (monitorPid !== null) {
          try {
            process.kill(monitorPid, "SIGKILL");
          } catch {
            // Already gone, which is the expected outcome.
          }
        }
      }
    },
    RUN_DEADLINE_MS + 5_000,
  );
});
