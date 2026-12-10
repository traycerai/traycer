import { afterEach, expect, it, vi } from "vitest";
import type {
  WindowsHandoffOutcome,
  WindowsHandoffRequest,
} from "../service/windows-handoff-record";

const state = vi.hoisted(() => ({
  done: Promise.withResolvers<unknown>(),
  before: [] as object[],
  calls: [] as string[],
  commandExit: 0,
}));
vi.mock("../service/windows-host-stop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../service/windows-host-stop")>()),
  selectWindowsHostStopWorker: () => "77777777-7777-4777-8777-777777777777",
  runWindowsHostStopWorker: async (
    _id: string,
    execute: (request: WindowsHandoffRequest) => Promise<WindowsHandoffOutcome>,
  ) => {
    try {
      const outcome = await execute({
        kind: "host",
        command: "host restart",
        args: ["host", "restart"],
        cwd: process.cwd(),
      });
      state.done.resolve(outcome);
      return outcome.exitCode;
    } catch (error) {
      state.done.reject(error);
      return 1;
    }
  },
}));
vi.mock("../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../logger")>();
  return { ...actual, createCliLogger: () => actual.noopLogger };
});
vi.mock("@traycer/protocol/config/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@traycer/protocol/config/store")>()),
  readFeatureSettingsSync: () => ({ agentRoles: false }),
}));
vi.mock("../data-migration-admission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data-migration-admission")>()),
  admitCliInvocation: () => Promise.resolve({ kind: "admitted" }),
}));
vi.mock("../runner/exit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runner/exit")>()),
  finishAndExit: () => Promise.resolve(),
  finishAfterProcessFatal: () => Promise.resolve(),
}));
vi.mock("../commands/host-restart", () => ({
  buildHostRestartCommand: () => async () => {
    state.calls.push("stop");
    await new Promise<void>((resolve) =>
      setImmediate(() => {
        const handler = process
          .listeners("uncaughtException")
          .find((listener) => !state.before.includes(listener));
        if (handler === undefined)
          throw new Error("worker did not install fatal handler");
        handler(new Error("worker fatal"), "uncaughtException");
        resolve();
      }),
    );
    state.calls.push("start");
    return { data: null, human: "finished", exitCode: state.commandExit };
  },
}));

const originalArgv = [...process.argv];
const originalExit = process.exitCode;
afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = originalExit;
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    for (const listener of process.listeners(event))
      if (!state.before.includes(listener))
        process.removeListener(event, listener);
  }
  vi.restoreAllMocks();
});

it.each([0, 1])(
  "worker dispatch records a fatal event when restart returns exit %s",
  async (code) => {
    vi.resetModules();
    state.done = Promise.withResolvers<unknown>();
    state.calls = [];
    state.commandExit = code;
    state.before = [
      ...process.listeners("uncaughtException"),
      ...process.listeners("unhandledRejection"),
    ];
    process.argv = [
      process.execPath,
      "traycer",
      "--windows-host-stop-worker",
      "77777777-7777-4777-8777-777777777777",
    ];
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await import("../index");
    const outcome = await state.done.promise;
    expect(state.calls).toEqual(["stop", "start"]);
    expect(outcome).toMatchObject({
      exitCode: 1,
      error: { message: "Traycer could not confirm the command finished." },
    });
  },
);
