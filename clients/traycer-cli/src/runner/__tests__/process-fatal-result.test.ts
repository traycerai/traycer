import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// Commands can finish while the process drains after a fatal error. Desktop
// trusts a terminal ok over a nonzero exit because it cannot distinguish a
// teardown abort from a fatal error. The CLI must report the failure itself.

const stdoutChunks: string[] = [];
const stderrChunks: string[] = [];
// Both streams in the order they were written, for assertions about order.
const writes: { stream: "stdout" | "stderr"; text: string }[] = [];

describe("terminal result after a process-fatal failure", () => {
  let priorExitCode: number | string | null | undefined;

  beforeEach(() => {
    priorExitCode = process.exitCode;
    process.exitCode = undefined;
    stdoutChunks.length = 0;
    stderrChunks.length = 0;
    writes.length = 0;
    vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
      callback: (() => void) | undefined,
    ) => {
      stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      writes.push({ stream: "stdout", text: stdoutChunks.at(-1) ?? "" });
      if (callback !== undefined) callback();
      return true;
    }) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(((
      chunk: string | Uint8Array,
      callback: (() => void) | undefined,
    ) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      writes.push({ stream: "stderr", text: stderrChunks.at(-1) ?? "" });
      if (callback !== undefined) callback();
      return true;
    }) as never);
    // `processFatal` is module state; a fresh import per test resets it.
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = priorExitCode;
  });

  function terminalEnvelope(): Record<string, unknown> | null {
    let terminal: Record<string, unknown> | null = null;
    for (const line of stdoutChunks.join("").split("\n")) {
      if (line.length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (parsed !== null && typeof parsed === "object") {
        const env = parsed as Record<string, unknown>;
        if (env.type === "result") terminal = env;
      }
    }
    return terminal;
  }

  it("reports an error envelope when the command succeeded but the process did not", async () => {
    const { markProcessFatal } = await import("../exit");
    const { runCommand } = await import("../runner");

    markProcessFatal(null);

    await runCommand(
      async () => ({ data: { ok: true }, human: "ok", exitCode: 0 }),
      { json: true, quiet: null, noProgress: null, noBootstrap: null },
    );

    const terminal = terminalEnvelope();
    expect(terminal?.status).toBe("error");
    expect((terminal?.error as Record<string, unknown>).code).toBe(
      "E_UNEXPECTED",
    );
    expect(process.exitCode).toBe(1);
  });

  it("a command that throws after a process-fatal failure still exits 1, not the thrown code", async () => {
    // The fatal handler defers the watchdog but records 1 immediately.
    // The first nonzero code wins even if the command later throws.
    const { finishAfterProcessFatal, markProcessFatal } =
      await import("../exit");
    const { runCommand } = await import("../runner");
    const { CLI_ERROR_CODES, CliError } = await import("../errors");

    await runCommand(
      async () => {
        markProcessFatal(null);
        await finishAfterProcessFatal();
        throw new CliError({
          code: CLI_ERROR_CODES.UNEXPECTED,
          message: "command failed after the fatal",
          details: null,
          exitCode: 3,
        });
      },
      { json: true, quiet: null, noProgress: null, noBootstrap: null },
    );

    expect(terminalEnvelope()?.status).toBe("error");
    expect(process.exitCode).toBe(1);
  });

  it("still emits the ok envelope when no process-fatal occurred", async () => {
    const { runCommand } = await import("../runner");

    await runCommand(
      async () => ({ data: { ok: true }, human: "ok", exitCode: 0 }),
      { json: true, quiet: null, noProgress: null, noBootstrap: null },
    );

    const terminal = terminalEnvelope();
    expect(terminal?.status).toBe("ok");
    expect(process.exitCode).toBe(0);
  });

  it("ends a command that threw CommandCancelled by re-raising its signal after its output is flushed, with no envelope or error line", async () => {
    const { runCommand } = await import("../runner");
    const { CommandCancelled } = await import("../errors");

    const listenersBefore = process.listenerCount("SIGINT");
    const kills: {
      args: unknown[];
      writesBefore: number;
      listeners: number;
    }[] = [];
    vi.spyOn(process, "kill").mockImplementation((...args: unknown[]) => {
      kills.push({
        args,
        writesBefore: writes.length,
        listeners: process.listenerCount("SIGINT"),
      });
      return true;
    });

    await runCommand(
      async (ctx) => {
        ctx.output.humanRequired("reminder");
        throw new CommandCancelled("SIGINT");
      },
      { json: false, quiet: null, noProgress: null, noBootstrap: null },
    );

    expect(kills).toHaveLength(1);
    expect(kills[0].args).toEqual([process.pid, "SIGINT"]);
    const reminderAt = writes.findIndex(
      (w) => w.stream === "stdout" && w.text.includes("reminder"),
    );
    expect(reminderAt).toBeGreaterThanOrEqual(0);
    expect(reminderAt).toBeLessThan(kills[0].writesBefore);
    expect(kills[0].listeners).toBe(listenersBefore);
    expect(terminalEnvelope()).toBeNull();
    expect(stdoutChunks.join("")).not.toContain('"status"');
    expect(stderrChunks.join("")).not.toContain("error:");
    expect(stderrChunks.join("")).not.toContain("E_UNEXPECTED");
    expect(process.exitCode).toBeUndefined();
  });

  it("finishes with the signal's shell status when the signal cannot be raised", async () => {
    const { runCommand } = await import("../runner");
    const { CommandCancelled } = await import("../errors");

    vi.spyOn(process, "kill").mockImplementation(() => {
      throw new Error("kill ENOSYS");
    });

    await runCommand(
      async () => {
        throw new CommandCancelled("SIGHUP");
      },
      { json: true, quiet: null, noProgress: null, noBootstrap: null },
    );

    expect(process.exitCode).toBe(129);
    expect(terminalEnvelope()).toBeNull();
    expect(stdoutChunks.join("")).not.toContain('"status"');
    expect(stderrChunks.join("")).not.toContain("error:");
    expect(stderrChunks.join("")).not.toContain("E_UNEXPECTED");
  });

  // Preserve the restart result so callers can tell whether the host
  // restarted despite a late fatal error.
  const restartResult = {
    data: { restarted: true, deferredForParkedActivation: false },
    human: "host restarted",
    exitCode: 0,
  };

  it("keeps the command's own result in the error envelope after a process-fatal failure", async () => {
    const { markProcessFatal } = await import("../exit");
    const { runCommand } = await import("../runner");

    await runCommand(
      async () => {
        markProcessFatal(null);
        return restartResult;
      },
      { json: true, quiet: null, noProgress: null, noBootstrap: null },
    );

    const terminal = terminalEnvelope();
    expect(terminal?.status).toBe("error");
    const error = terminal?.error as Record<string, unknown>;
    expect(error.code).toBe("E_UNEXPECTED");
    expect(error.details).toEqual({
      commandExitCode: 0,
      commandResult: { restarted: true, deferredForParkedActivation: false },
    });
    expect(process.exitCode).toBe(1);
  });

  it("prints the command's human text ahead of the error line after a process-fatal failure", async () => {
    const { markProcessFatal } = await import("../exit");
    const { runCommand } = await import("../runner");

    await runCommand(
      async () => {
        markProcessFatal(null);
        return restartResult;
      },
      { json: false, quiet: null, noProgress: null, noBootstrap: null },
    );

    expect(stdoutChunks.join("")).not.toContain('"status":"ok"');
    // Use the combined log to check ordering across streams.
    const humanAt = writes.findIndex(
      (w) => w.stream === "stdout" && w.text.includes("host restarted"),
    );
    const errorAt = writes.findIndex(
      (w) => w.stream === "stderr" && w.text.includes("E_UNEXPECTED"),
    );
    expect(humanAt).toBeGreaterThanOrEqual(0);
    expect(errorAt).toBeGreaterThanOrEqual(0);
    expect(humanAt).toBeLessThan(errorAt);
    expect(process.exitCode).toBe(1);
  });

  it("keeps the command's human text off stdout under --quiet after a process-fatal failure", async () => {
    const { markProcessFatal } = await import("../exit");
    const { runCommand } = await import("../runner");

    await runCommand(
      async () => {
        markProcessFatal(null);
        return restartResult;
      },
      { json: false, quiet: true, noProgress: null, noBootstrap: null },
    );

    expect(stdoutChunks.join("")).not.toContain("host restarted");
    expect(process.exitCode).toBe(1);
  });
});
