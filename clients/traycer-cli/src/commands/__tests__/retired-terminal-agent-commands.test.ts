import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const INDEX_PATH = fileURLToPath(new URL("../../index.ts", import.meta.url));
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

interface CliRun {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Resolves once `pid` has a handler for SIGTERM, read from the caught-signal
 * mask in `/proc/<pid>/status`. Nothing else tells the test the command is
 * past startup: the retired monitor prints nothing. Bun catches no SIGTERM of
 * its own (Node does), so under `bun` the bit is the command's handler.
 */
async function sigtermHandled(pid: number): Promise<void> {
  const SIGTERM_BIT = 1n << 14n;
  for (;;) {
    const status = await readFile(`/proc/${String(pid)}/status`, "utf8");
    const caught = /^SigCgt:\s*([0-9a-f]+)$/m.exec(status);
    if (caught !== null && (BigInt(`0x${caught[1]}`) & SIGTERM_BIT) !== 0n) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function runCli(
  home: string,
  args: readonly string[],
  options: {
    readonly stdin: string | null;
    readonly terminate: NodeJS.Signals | null;
  },
): Promise<CliRun> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
  };
  delete env.TRAYCER_DATA_DIR;
  delete env.TRAYCER_AGENT_CLI_SURFACE;
  return new Promise((resolve, reject) => {
    const child = spawn("bun", [INDEX_PATH, ...args], {
      cwd: home,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 15_000,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });

    const terminate = options.terminate;
    if (terminate === null) {
      child.stdin.end(options.stdin ?? undefined);
      return;
    }
    // stdin stays open, so only the signal can end the command.
    const pid = child.pid;
    if (pid === undefined) return;
    sigtermHandled(pid).then(() => child.kill(terminate), reject);
  });
}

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
  ])("$label exits quietly with its legacy arguments", async ({ args }) => {
    const home = await createHome();
    const result = await runCli(home, args, {
      stdin: '{"hook_event_name":"Stop"}',
      terminate: null,
    });

    expect(result).toEqual({ code: 0, signal: null, stdout: "", stderr: "" });
  });

  // The handler is found through `/proc`, which only Linux has.
  it.runIf(process.platform === "linux")(
    "monitor exits quietly on SIGTERM",
    async () => {
      const home = await createHome();
      const result = await runCli(home, ["monitor"], {
        stdin: null,
        terminate: "SIGTERM",
      });

      expect(result).toEqual({
        code: 0,
        signal: null,
        stdout: "",
        stderr: "",
      });
    },
  );

  it("monitor exits quietly when stdin closes", async () => {
    const home = await createHome();
    const result = await runCli(home, ["monitor"], {
      stdin: null,
      terminate: null,
    });

    expect(result).toEqual({ code: 0, signal: null, stdout: "", stderr: "" });
  });
});
