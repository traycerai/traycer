import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Integration counterpart to the fake-child unit tests in
// `traycer-cli-envelope.test.ts`: a REAL subprocess, REAL pipes and REAL
// timers, so this proves the wiring end to end rather than the timer
// arithmetic in isolation.
//
// The regression it guards is traycer#585/#589: `CLI_STREAM_TIMEOUT_MS` was
// an absolute ceiling, so Desktop SIGKILLed the CLI 10 minutes into a host
// download that was still transferring - which is why a 700MB+ archive
// could never install on a slow link. The budget is now inactivity, and a
// child that keeps reporting must survive past it.

const scriptDir = mkdtempSync(join(tmpdir(), "traycer-cli-idle-itest-"));

vi.mock("../cli-discovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli-discovery")>();
  return {
    ...actual,
    discoverCli: async () => ({
      kind: "manifest" as const,
      binaryPath: join(scriptDir, "fake-cli.mjs"),
      version: "1.1.8-rc.2",
    }),
    resolveBundledCliPath: async () => join(scriptDir, "fake-cli.mjs"),
  };
});

import {
  runBundledTraycerCliJson,
  spawnDetachedBundledTraycerCliJson,
  streamTraycerCliJson,
  streamBundledTraycerCliJson,
} from "../traycer-cli";

// Stands in for `traycer host download --json`: emits NDJSON progress on a
// tick, then a terminal ok. `node` runs it directly (the shebang keeps it
// spawnable as a bare command path).
function writeFakeCli(opts: {
  readonly tickMs: number;
  readonly ticks: number;
  readonly trailingSilenceMs: number;
  readonly exitAfterSilence: boolean;
}): void {
  const script = `#!/usr/bin/env node
const tickMs = ${opts.tickMs};
const ticks = ${opts.ticks};
const trailingSilenceMs = ${opts.trailingSilenceMs};
const exitAfterSilence = ${String(opts.exitAfterSilence)};
let sent = 0;
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
// The real CLI reports its first stage as soon as the command body starts
// (\`resolve\`, before any transfer), so the budget only ever has to cover
// process startup - never a whole transfer.
emit({
  type: "progress",
  stage: "resolve",
  percent: null,
  bytes: null,
  totalBytes: null,
  message: "resolving host 1.1.8-rc.2",
  timestamp: new Date().toISOString(),
});
const timer = setInterval(() => {
  sent += 1;
  emit({
    type: "progress",
    stage: "download",
    percent: Math.round((sent / ticks) * 100),
    bytes: sent * 1024 * 1024,
    totalBytes: ticks * 1024 * 1024,
    message: "downloading host 1.1.8-rc.2",
    timestamp: new Date().toISOString(),
  });
  if (sent >= ticks) {
    clearInterval(timer);
    setTimeout(() => {
      if (exitAfterSilence) {
        emit({ type: "result", status: "ok", data: { version: "1.1.8-rc.2" } });
        process.exit(0);
      }
      // Otherwise hang forever: the idle budget is the only thing that can
      // end this process.
      setInterval(() => undefined, 1000);
    }, trailingSilenceMs);
  }
}, tickMs);
`;
  const path = join(scriptDir, "fake-cli.mjs");
  writeFileSync(path, script, "utf8");
  chmodSync(path, 0o755);
}

beforeAll(() => {
  process.env.TRAYCER_TEST_FAKE_CLI = "1";
});

afterAll(() => {
  rmSync(scriptDir, { recursive: true, force: true });
});

describe("streamed Desktop park replacement permission exchange", () => {
  it("answers two child questions in order without passing account material", async () => {
    const script = String.raw`#!/usr/bin/env node
const enabled = process.argv.includes("--desktop-check-replacement");
if (!enabled) {
  process.stdout.write(JSON.stringify({ type: "result", status: "ok", data: { answers: "missing-flag", argv: process.argv.slice(2) } }) + "\n");
} else {
  let answers = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => {
    answers += chunk;
    if (answers.length === 1) {
      process.stdout.write(JSON.stringify({ type: "progress", stage: "desktop-check-replacement", percent: null, bytes: null, totalBytes: null, message: "generation-B" }) + "\n");
    } else {
      process.stdout.write(JSON.stringify({ type: "result", status: "ok", data: { answers, argv: process.argv.slice(2) } }) + "\n");
      process.exit(0);
    }
  });
  process.stdout.write(JSON.stringify({ type: "progress", stage: "desktop-check-replacement", percent: null, bytes: null, totalBytes: null, message: "generation-A" }) + "\n");
}
`;
    const path = join(scriptDir, "fake-cli.mjs");
    writeFileSync(path, script, "utf8");
    chmodSync(path, 0o755);
    const checked: string[] = [];
    const result = await streamBundledTraycerCliJson<{
      answers: string;
      argv: string[];
    }>({
      args: ["host", "download", "--automatic"],
      authorizeParkReplacement: async (generation) => {
        checked.push(generation);
        return generation === "generation-A";
      },
      onEvent: () => undefined,
      env: null,
      idleTimeoutMs: 5_000,
      signal: null,
    });
    expect(checked).toEqual(["generation-A", "generation-B"]);
    expect(result.data.answers).toBe("10");
    expect(result.data.argv).toEqual([
      "host",
      "download",
      "--automatic",
      "--json",
      "--desktop-check-replacement",
    ]);
  }, 30_000);
});

describe("streamTraycerCliJson idle budget against a real subprocess", () => {
  it("keeps a child alive far past the budget while it keeps reporting", async () => {
    // 15 ticks x 200ms = 3s of runtime under a 1.2s budget. Under the old
    // absolute-ceiling semantics this child would have been SIGKILLed at
    // 1.2s with progress still flowing - the exact shape of the reported
    // failure, just compressed in time.
    writeFakeCli({
      tickMs: 200,
      ticks: 15,
      trailingSilenceMs: 0,
      exitAfterSilence: true,
    });
    const progress: number[] = [];
    const started = Date.now();
    const result = await streamTraycerCliJson<{ version: string }>({
      args: ["host", "download", "--automatic"],
      onEvent: (event) => {
        if (event.type === "progress" && event.percent !== null) {
          progress.push(event.percent);
        }
      },
      env: null,
      idleTimeoutMs: 1_200,
      signal: null,
    });
    const elapsed = Date.now() - started;

    expect(result.data.version).toBe("1.1.8-rc.2");
    expect(progress).toHaveLength(15);
    expect(elapsed).toBeGreaterThan(2_500);
  }, 30_000);

  describe("tells the CLI the app is behind it, so a lock it takes can say so", () => {
    beforeAll(() => {
      const script = `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  type: "result",
  status: "ok",
  data: { initiator: process.env.TRAYCER_HOST_UPDATE_INITIATOR },
}) + "\\n");
`;
      const path = join(scriptDir, "fake-cli.mjs");
      writeFileSync(path, script, "utf8");
      chmodSync(path, 0o755);
    });

    it("on a streamed command", async () => {
      const result = await streamTraycerCliJson<{ initiator: string }>({
        args: ["host", "download", "--automatic"],
        onEvent: () => undefined,
        env: null,
        idleTimeoutMs: 5_000,
        signal: null,
      });
      expect(result.data.initiator).toBe("desktop");
    }, 30_000);

    it("on a command it waits for", async () => {
      const result = await runBundledTraycerCliJson<{ initiator: string }>([
        "host",
        "restart",
      ]);
      expect(result.initiator).toBe("desktop");
    }, 30_000);

    it("on a detached command", async () => {
      const run = await spawnDetachedBundledTraycerCliJson<{
        initiator: string;
      }>({
        args: ["host", "stop"],
        outputDir: join(scriptDir, "detached"),
        outputStem: "stop",
      });
      expect((await run.completion).initiator).toBe("desktop");
    }, 30_000);
  });

  it("kills a child that stops reporting, once the budget elapses", async () => {
    writeFakeCli({
      tickMs: 100,
      ticks: 3,
      trailingSilenceMs: 0,
      exitAfterSilence: false,
    });
    const idleBudgetMs = 700;
    // `armIdleTimer()` runs immediately BEFORE `onEvent` (see `traycer-cli.ts`),
    // so this stamp is a hair LATER than the arming point the timer actually
    // counts from. The tolerance covers that ordering and clock granularity -
    // sub-millisecond in practice - and nothing else. It is not slack for a
    // slow machine: the measurement below is deliberately independent of how
    // fast the machine is.
    const armStampToleranceMs = 50;
    let lastEventAt: number | null = null;
    const started = Date.now();
    await expect(
      streamTraycerCliJson<unknown>({
        args: ["host", "download", "--automatic"],
        onEvent: () => {
          lastEventAt = Date.now();
        },
        env: null,
        idleTimeoutMs: idleBudgetMs,
        signal: null,
      }),
    ).rejects.toThrow(`produced no output for ${idleBudgetMs}ms`);
    const killedAt = Date.now();

    // Killed only after the last SIGNAL plus the budget, never before - which
    // is what the budget being an INACTIVITY budget actually means.
    //
    // Measured from the last observed event rather than from spawn, and that
    // is the whole point of this shape. The previous form asserted
    // `Date.now() - started >= 900`, which silently presumed the three 100ms
    // ticks had landed before the budget could expire - i.e. it presumed the
    // child had STARTED promptly. On a loaded machine where node takes longer
    // than the budget to produce its first byte, the kill is correct, the
    // rejection is correct, and only the presumption fails: measured 712ms and
    // 704ms against a floor of 900 in a deterministic slow-spawn probe. Timing
    // out a process is exactly what should happen there, so the test must not
    // read it as a regression.
    //
    // The spawn-relative floor is gone rather than widened, because widening it
    // would keep the same presumption and merely make it rarer.
    //
    // NOT asserted here, deliberately: that any event was observed at all.
    // "Events refresh the budget" is the property of the sibling case above,
    // which drives 15 of them under a budget a third of its runtime. Asserting
    // it here as well would re-introduce the presumption this shape exists to
    // remove. When nothing was observed, the budget legitimately runs from
    // spawn, and `started` is the correct reference point.
    const lastSignalAt = lastEventAt ?? started;
    expect(killedAt - lastSignalAt).toBeGreaterThanOrEqual(
      idleBudgetMs - armStampToleranceMs,
    );
  }, 20_000);
  it("settles on the killed child's exit while a grandchild still holds its stdout", async () => {
    // The child reports once, spawns a grandchild that inherits stdout and
    // outlives it, then goes silent. SIGKILL ends the child, but `close`
    // waits for the grandchild's copy of the pipe, so only `exit` can settle.
    const grandchildLifetimeMs = 8_000;
    const pidFile = join(scriptDir, "grandchild.pid");
    const script = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
process.stdout.write(JSON.stringify({ type: "progress", stage: "resolve", percent: null, bytes: null, totalBytes: null, message: "resolving", timestamp: new Date().toISOString() }) + "\\n");
const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => undefined, ${grandchildLifetimeMs})"], { stdio: ["ignore", "inherit", "inherit"] });
writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));
setInterval(() => undefined, 1000);
`;
    const path = join(scriptDir, "fake-cli.mjs");
    writeFileSync(path, script, "utf8");
    chmodSync(path, 0o755);
    const idleBudgetMs = 700;
    const started = Date.now();
    try {
      await expect(
        streamTraycerCliJson<unknown>({
          args: ["host", "download", "--automatic"],
          onEvent: () => undefined,
          env: null,
          idleTimeoutMs: idleBudgetMs,
          signal: null,
        }),
      ).rejects.toThrow(`produced no output for ${idleBudgetMs}ms`);
      expect(Date.now() - started).toBeLessThan(grandchildLifetimeMs - 3_000);
    } finally {
      if (existsSync(pidFile)) {
        try {
          process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
  }, 30_000);
});
