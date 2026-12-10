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
  command: "host restart" as "host restart" | "host update",
  needsStatus: false,
}));
vi.mock("../service/windows-host-stop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../service/windows-host-stop")>()),
  selectWindowsHostStopWorker: () => "77777777-7777-4777-8777-777777777777",
  runWindowsHostStopWorker: async (
    _id: string,
    execute: (request: WindowsHandoffRequest) => Promise<WindowsHandoffOutcome>,
  ) => {
    try {
      const worker = await import("../host/windows-host-stop-handoff");
      const outcome = await worker.asWindowsHostStopWorker("exit", async () => {
        const result = await execute({
          kind: "host",
          command: state.command,
          args: state.command.split(" "),
          cwd: process.cwd(),
        });
        state.needsStatus = worker.updateFailureNeedsHandoffStatus();
        return result;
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
async function runBody() {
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
  return {
    data: { restarted: true },
    human: "finished",
    exitCode: state.commandExit,
  };
}
vi.mock("../commands/host-restart", () => ({
  buildHostRestartCommand: () => runBody,
}));
vi.mock("../commands/host-update", () => ({
  buildHostUpdateCommand: () => runBody,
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
    state.command = "host restart";
    state.needsStatus = false;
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
      error: {
        code: "E_UNEXPECTED",
        details: { commandExitCode: code, commandResult: { restarted: true } },
      },
    });
  },
);

it("a fatal detached update requests a hand-off status after its command completes", async () => {
  vi.resetModules();
  state.done = Promise.withResolvers<unknown>();
  state.calls = [];
  state.commandExit = 0;
  state.command = "host update";
  state.needsStatus = false;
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
  await expect(state.done.promise).resolves.toMatchObject({
    exitCode: 1,
    error: { code: "E_UNEXPECTED" },
  });
  expect(state.calls).toEqual(["stop", "start"]);
  expect(state.needsStatus).toBe(true);
});
