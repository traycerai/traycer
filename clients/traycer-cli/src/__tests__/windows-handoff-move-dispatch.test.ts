import { afterEach, expect, it, vi } from "vitest";
import type {
  WindowsHandoffOutcome,
  WindowsHandoffRequest,
} from "../service/windows-handoff-record";

const state = vi.hoisted(() => ({
  done: Promise.withResolvers<unknown>(),
  seen: [] as number[],
}));
vi.mock("../service/windows-host-stop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../service/windows-host-stop")>()),
  selectWindowsHostStopWorker: () => "77777777-7777-4777-8777-777777777777",
  runWindowsHostStopWorker: async (
    _id: string,
    execute: (request: WindowsHandoffRequest) => Promise<WindowsHandoffOutcome>,
  ) => {
    try {
      state.done.resolve(
        await execute({
          kind: "move",
          id: "m-00000000-0000-4000-8000-000000000001",
          revision: 1,
          acceptedDigest: null,
          plannedDigest: null,
        }),
      );
    } catch (error) {
      state.done.reject(error);
    }
    return 0;
  },
}));
vi.mock("../data-migration/commands/data-migrate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../data-migration/commands/data-migrate")
  >()),
  runHandedOffDataMove: () => {
    state.seen = [
      process.listenerCount("uncaughtException"),
      process.listenerCount("unhandledRejection"),
    ];
    return Promise.resolve({ exitCode: 0, error: null, data: null, text: [] });
  },
}));
vi.mock("../runner/exit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runner/exit")>()),
  finishAndExit: () => Promise.resolve(),
}));
const argv = [...process.argv];
afterEach(() => {
  process.argv = argv;
});

it("dispatches a move without installing host process-failure handlers", async () => {
  const before = [
    process.listenerCount("uncaughtException"),
    process.listenerCount("unhandledRejection"),
  ];
  process.argv = [
    process.execPath,
    "traycer",
    "--windows-host-stop-worker",
    "77777777-7777-4777-8777-777777777777",
  ];
  await import("../index");
  await expect(state.done.promise).resolves.toMatchObject({ exitCode: 0 });
  expect(state.seen).toEqual(before);
});
