import { afterEach, expect, it, vi } from "vitest";
import type {
  WindowsHandoffOutcome,
  WindowsHandoffRequest,
} from "../service/windows-handoff-record";

const state = vi.hoisted(() => ({
  done: Promise.withResolvers<unknown>(),
  before: [] as object[],
  calls: [] as string[],
  args: null as string[] | null,
  updateBuilderCalls: 0,
  commandExit: 0,
  command: "host restart" as "host restart" | "host update",
  fatalOnRefusal: false,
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
      const outcome = await worker.asWindowsHostStopWorker(async () => {
        const result = await execute({
          kind: "host",
          command: state.command,
          args: state.args ?? state.command.split(" "),
          cwd: process.cwd(),
        });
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
  return {
    ...actual,
    createCliLogger: () => ({
      ...actual.noopLogger,
      error: (message: string) => {
        if (!state.fatalOnRefusal || message !== "CLI command failed") return;
        const handler = process
          .listeners("uncaughtException")
          .find((listener) => !state.before.includes(listener));
        if (handler === undefined)
          throw new Error("worker did not install fatal handler");
        handler(new Error("worker fatal"), "uncaughtException");
      },
    }),
  };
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
  if (state.fatalOnRefusal) {
    const { CLI_ERROR_CODES, cliError } = await import("../runner/errors");
    throw cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: "busy refusal",
      details: { session: "active" },
      exitCode: 7,
    });
  }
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
  buildHostUpdateCommand: () => {
    state.updateBuilderCalls += 1;
    return runBody;
  },
}));

const originalArgv = [...process.argv];
const originalExit = process.exitCode;
afterEach(() => {
  state.args = null;
  state.updateBuilderCalls = 0;
  process.argv = originalArgv;
  process.exitCode = originalExit;
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    for (const listener of process.listeners(event))
      if (!state.before.includes(listener))
        process.removeListener(event, listener);
  }
  vi.restoreAllMocks();
});

it("a handed-off forced update with no baked ML-DSA key fails before its update body", async () => {
  vi.resetModules();
  state.done = Promise.withResolvers<unknown>();
  state.calls = [];
  state.command = "host update";
  state.args = [
    "host",
    "update",
    "--force",
    "--require-mldsa-host-update",
  ];
  state.updateBuilderCalls = 0;
  state.fatalOnRefusal = false;
  state.before = [
    ...process.listeners("uncaughtException"),
    ...process.listeners("unhandledRejection"),
  ];

  const originalPlatform = Object.getOwnPropertyDescriptor(
    process,
    "platform",
  );
  if (originalPlatform === undefined) throw new Error("no platform");
  const { config } = await import("../config");
  const originalMldsaKeys = config.hostTrustedMldsaPubkeys;

  try {
    Object.defineProperty(process, "platform", {
      ...originalPlatform,
      value: "win32",
    });
    process.argv = [
      process.execPath,
      "traycer",
      "--windows-host-stop-worker",
      "77777777-7777-4777-8777-777777777777",
    ];
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    config.hostTrustedMldsaPubkeys = [];
    const cgroupRelocationModule = await import("../host/cgroup-relocation");
    const relocationSpy = vi
      .spyOn(cgroupRelocationModule, "relocateOutOfHostCgroupIfNeeded")
      .mockResolvedValue({ kind: "not-needed" });
    const windowsHostStopModule = await import("../service/windows-host-stop");
    const handoffSpy = vi
      .spyOn(windowsHostStopModule, "handoffWindowsHostStop")
      .mockResolvedValue(null);
    await import("../index");

    await expect(state.done.promise).resolves.toMatchObject({
      exitCode: 1,
      errorMessage:
        "This CLI cannot verify the host update. Update the Traycer CLI and try again.",
      noRelaunch: false,
      text: null,
    });
    expect(state.updateBuilderCalls).toBe(0);
    expect(state.calls).toEqual([]);
    expect(handoffSpy).not.toHaveBeenCalled();
    expect(relocationSpy).not.toHaveBeenCalled();
  } finally {
    config.hostTrustedMldsaPubkeys = originalMldsaKeys;
    Object.defineProperty(process, "platform", originalPlatform);
  }
});

it.each([0, 1])(
  "worker dispatch preserves the returned result after a fatal event at exit %s",
  async (code) => {
    vi.resetModules();
    state.done = Promise.withResolvers<unknown>();
    state.calls = [];
    state.commandExit = code;
    state.command = "host restart";
    state.fatalOnRefusal = false;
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
      exitCode: code,
      errorMessage: null,
      noRelaunch: false,
      text: "finished",
    });
  },
);

it("keeps the refusal message when a fatal follows the command failure", async () => {
  vi.resetModules();
  state.done = Promise.withResolvers<unknown>();
  state.calls = [];
  state.command = "host restart";
  state.fatalOnRefusal = true;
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
    exitCode: 7,
    errorMessage: "busy refusal",
    noRelaunch: false,
    text: null,
  });
});
