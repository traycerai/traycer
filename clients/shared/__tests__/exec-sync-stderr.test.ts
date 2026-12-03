import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

// `execFileSync` copies a failing child's stderr straight into THIS
// process's stderr unless `stdio` is given - so the parent's own fd 2 is
// exactly what a production caller's fix must keep clean. That fd cannot be
// observed from inside the SAME process (it is not routed through
// `process.stderr.write`, which is the only stream vitest's reporter can
// see), so this suite runs the real production functions in a real Bun
// SUBPROCESS and captures THAT subprocess's stderr from the outside, via
// `spawnSync`. A fake `ps` on PATH writes a unique marker to stderr and
// exits 1. It exercises stderr capture for the credentials reader, which
// still uses PATH, and proves the shared reader bypasses the PATH entry.
//
// POSIX only - `describe.skipIf(process.platform === "win32")` below.
const STDERR_MARKER = "FAKE-PS-STDERR-MARKER";
const RESULT_PREFIX = "RESULT:";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(THIS_DIR, "fixtures");
const PRODUCTION_WORKER = join(FIXTURES_DIR, "exec-sync-stderr-worker.ts");
const RAW_CONTROL_WORKER = join(
  FIXTURES_DIR,
  "exec-sync-stderr-raw-control-worker.ts",
);

let sandboxDir = "";
let fakePsLogPath = "";

beforeEach(() => {
  sandboxDir = mkdtempSync(join(tmpdir(), "traycer-exec-sync-stderr-"));
  const fakePsPath = join(sandboxDir, "ps");
  writeFileSync(
    fakePsPath,
    [
      "#!/bin/sh",
      `echo "${STDERR_MARKER}" >&2`,
      'echo "invoked $$ $(date +%s)" >> "$FAKE_PS_INVOKED_LOG"',
      "exit 1",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  // `writeFileSync`'s `mode` only applies at CREATE time on some platforms;
  // set it explicitly so the fake `ps` is always executable.
  chmodSync(fakePsPath, 0o755);
  fakePsLogPath = join(sandboxDir, "invoked.log");
  writeFileSync(fakePsLogPath, "");
});

afterEach(() => {
  rmSync(sandboxDir, { recursive: true, force: true });
});

interface WorkerRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runWorker(
  scriptPath: string,
  extraEnv: Readonly<Record<string, string>>,
): WorkerRun {
  const result = spawnSync("bun", ["run", scriptPath], {
    encoding: "utf8",
    timeout: 15_000,
    env: {
      ...process.env,
      // The fake runs if the worker looks up `ps` on PATH.
      PATH: `${sandboxDir}:${process.env.PATH ?? ""}`,
      FAKE_PS_INVOKED_LOG: fakePsLogPath,
      ...extraEnv,
    },
  });
  // A worker that failed to launch at all must not be read as "produced no
  // marker" - that would pass every negative assertion below vacuously.
  if (result.error !== undefined) {
    throw new Error(
      `worker failed to launch at ${scriptPath}: ${result.error.message}`,
    );
  }
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function readResultLine(stdout: string): unknown {
  const line = stdout.split("\n").find((l) => l.startsWith(RESULT_PREFIX));
  expect(
    line,
    `worker produced no ${RESULT_PREFIX} line; stdout was:\n${stdout}`,
  ).toBeDefined();
  const definedLine = line;
  if (definedLine === undefined) {
    throw new Error("unreachable: asserted above");
  }
  return JSON.parse(definedLine.slice(RESULT_PREFIX.length));
}

/** Real proof the fake `ps` actually ran, not just that nothing crashed. */
function fakePsInvocationCount(): number {
  return readFileSync(fakePsLogPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0).length;
}

describe.skipIf(process.platform === "win32")(
  "process readers with a stderr-writing ps on PATH",
  () => {
    beforeAll(() => {
      const result = spawnSync("bun", ["--version"]);
      if (result.error !== undefined || result.status !== 0) {
        throw new Error(
          "this suite spawns worker fixtures with Bun; install Bun 1.4.4 (repo toolchain)",
        );
      }
    });

    it("the shared process-age reader uses the system ps instead of the PATH shim", () => {
      const { status, stdout, stderr } = runWorker(PRODUCTION_WORKER, {
        WORKER_TARGET: "shared",
      });
      expect(status).toBe(0);
      expect(stderr).not.toContain(STDERR_MARKER);
      expect(readResultLine(stdout)).toEqual(expect.any(Number));
      expect(fakePsInvocationCount()).toBe(0);
    });

    // `queryPidStartFingerprint` (protocol/src/config/credentials-lock.ts)
    // shells out to `ps` via `psLstart` only on a POSIX platform that is NOT
    // Linux - Linux reads `/proc/<pid>/stat` directly and never spawns
    // anything, so this fake-`ps`-on-PATH harness cannot observe it there.
    it.skipIf(process.platform === "linux")(
      "protocol/src/config/credentials-lock.ts: ownPidStartFingerprint never forwards the child's stderr",
      () => {
        const { status, stdout, stderr } = runWorker(PRODUCTION_WORKER, {
          WORKER_TARGET: "protocol",
        });
        expect(status).toBe(0);
        expect(stderr).not.toContain(STDERR_MARKER);
        expect(readResultLine(stdout)).toBeNull();
        expect(fakePsInvocationCount()).toBeGreaterThan(0);
      },
    );

    // Non-vacuity control: the SAME harness (fake `ps` first on PATH, the
    // same subprocess-stderr capture) running a raw `execFileSync("ps", ...)`
    // WITHOUT `stdio` - plain inline code, never production - DOES show the
    // marker. Without this, a harness bug that captured nothing at all (a
    // wrong fd, a PATH override that never took) would make the two
    // negative assertions above pass for the wrong reason.
    it("control: a raw execFileSync without `stdio` DOES leak the child's stderr into the worker's own stderr", () => {
      const { status, stdout, stderr } = runWorker(RAW_CONTROL_WORKER, {});
      expect(status).toBe(0);
      expect(stderr).toContain(STDERR_MARKER);
      expect(readResultLine(stdout)).toBeNull();
      expect(fakePsInvocationCount()).toBeGreaterThan(0);
    });
  },
);
