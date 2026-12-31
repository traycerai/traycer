import { execFile } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// Use a real subprocess and pipe. Teardown can truncate asynchronous writes
// larger than the pipe buffer even on success. Synchronous file redirection
// hides that failure. The small control verifies the same worker emits output.

const WORKER = join(import.meta.dirname, "fixtures", "large-result-worker.ts");

// macOS and Linux both cap a pipe at 64 KiB. `LARGE` must exceed it by
// enough that a truncated write cannot coincidentally still parse.
const PIPE_BUFFER_BYTES = 65_536;
const SMALL_PAYLOAD_BYTES = 1_024;
const LARGE_PAYLOAD_BYTES = 200_000;

// Spawning bun and compiling the fixture exceeds vitest's default 5s budget
// on a cold cache.
const SPAWN_TIMEOUT_MS = 30_000;

interface WorkerRun {
  readonly stdout: string;
  readonly error: Error | null;
}

// Exercise Bun flushing on the development path. The released Node SEA
// can also truncate pipe writes, but this worker only tests Bun.
function runWorker(payloadBytes: number): Promise<WorkerRun> {
  return new Promise((resolve) => {
    execFile(
      "bun",
      ["run", WORKER],
      {
        encoding: "utf8",
        // Well above LARGE so a maxBuffer kill can never be mistaken for
        // the truncation this test is about.
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, WORKER_PAYLOAD_BYTES: String(payloadBytes) },
      },
      (error, stdout) => {
        resolve({ stdout: String(stdout), error });
      },
    );
  });
}

function terminalResultOf(stdout: string): unknown {
  const lines = stdout.split("\n").filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A truncated terminal line lands here - that IS the bug, so fall
      // through and let the caller's assertion report the miss.
      continue;
    }
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      (parsed as { type: unknown }).type === "result"
    ) {
      return parsed;
    }
  }
  return null;
}

describe("runner stdout survives process.exit", () => {
  it(
    "delivers a terminal result line larger than the 64 KiB pipe buffer",
    async () => {
      // Guard on the CONSTANT, not on observed stdout: this is what keeps
      // the test meaningful if the payload is ever tuned down, and unlike
      // an assertion on `run.stdout.length` it stays independent of the
      // defect under test (a truncated run lands at exactly 65,536 bytes,
      // which would report as a byte-count mismatch rather than as the
      // missing envelope that actually breaks Desktop).
      expect(LARGE_PAYLOAD_BYTES).toBeGreaterThan(PIPE_BUFFER_BYTES);

      const run = await runWorker(LARGE_PAYLOAD_BYTES);
      expect(run.error).toBeNull();

      const terminal = terminalResultOf(run.stdout);
      expect(terminal).toMatchObject({ type: "result", status: "ok" });
      expect(
        (terminal as { data: { filler: string } }).data.filler.length,
      ).toBe(LARGE_PAYLOAD_BYTES);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "delivers a terminal result line smaller than the pipe buffer",
    async () => {
      const run = await runWorker(SMALL_PAYLOAD_BYTES);

      expect(run.error).toBeNull();
      expect(run.stdout.length).toBeLessThan(PIPE_BUFFER_BYTES);

      const terminal = terminalResultOf(run.stdout);
      expect(terminal).toMatchObject({ type: "result", status: "ok" });
      expect(
        (terminal as { data: { filler: string } }).data.filler.length,
      ).toBe(SMALL_PAYLOAD_BYTES);
    },
    SPAWN_TIMEOUT_MS,
  );
});
