import type { SimulatorCatalogRecord } from "@traycer/protocol/host/simulator/catalog-contracts";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SimulatorSessionsState } from "@/lib/simulator-view/simulator-sessions-coordinator";
import {
  resetSimulatorPendingOpensForTests,
  useSimulatorPendingOpensStore,
} from "@/stores/epics/simulator-pending-opens-store";
import type { ComputerClient } from "../../../../client";
import { fakeRemote } from "../../../create/__tests__/fake-remote";
import { startOpening, type OpenRequest } from "../opens";

const world = vi.hoisted(() => ({
  toast: vi.fn(),
  hasCopies: vi.fn(),
  openSimulator: vi.fn(),
  live: null as SimulatorSessionsState | null,
  heard: () => undefined as void,
  remote: null as ComputerClient["remote"],
  release: vi.fn(),
}));

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
}));
vi.mock("../../../parts", () => ({ toast: world.toast }));
vi.mock("../calls", () => ({
  V11: { major: 1, minor: 1 },
  serves: () => true,
  reread: () => undefined,
  hasCopies: world.hasCopies,
  openSimulator: world.openSimulator,
}));
vi.mock("../../connection", () => ({
  KEPT_MS: 0,
  holdOwner: async () => ({ remote: world.remote, release: world.release }),
}));
vi.mock("../sessions", () => ({
  simulatorsOf: () => world.live,
  watchSimulators: (_remote: unknown, _task: string, listener: () => void) => {
    world.heard = listener;
    return () => undefined;
  },
}));

const flush = () => vi.advanceTimersByTimeAsync(0);
const pendingOpens = () =>
  Object.values(useSimulatorPendingOpensStore.getState().byRequestId);

const answer = {
  simulator: { simulatorId: "udid-1", platform: "ios", name: "iPhone 16" },
  session: { sessionId: "session-1", instanceKey: "udid-1" },
};

const listedRecord: SimulatorCatalogRecord = {
  epicId: "task-1",
  hostId: "host-1",
  sessionId: "session-1",
  inventoryRevision: 1,
  lastActivityAt: 100,
  instanceKey: "udid-1",
  simulatorId: "udid-1",
  name: "iPhone 16",
  platform: "ios",
  version: "18.0",
  cloneOf: null,
  drivenByAgent: false,
  idleUntil: null,
  endedReason: null,
};

function publish(state: {
  opening: readonly { requestId: string }[];
  sessions: readonly object[];
}) {
  world.live = {
    hostId: "host-1",
    lifecycle: "live",
    errorMessage: null,
    refresh: () => undefined,
    retry: () => undefined,
    state: {
      revision: 1,
      hostId: "host-1",
      platforms: [],
      packState: { kind: "ready", reason: null, progress: null },
      hubState: { kind: "running", lastError: null },
      simulators: [],
      booting: [],
      opening: [...state.opening],
      sessions: state.sessions.map((session) => ({
        epicId: "task-1",
        ownerUserId: "user-1",
        hostId: "host-1",
        simulatorId: "udid-1",
        platform: "ios",
        openedAt: "2026-01-01T00:00:00.000Z",
        agentId: null,
        ...session,
      })),
    },
  };
  world.heard();
}

function setup(instance: OpenRequest["instance"]) {
  const { remote, sendUnary } = fakeRemote(1);
  const cut = new AbortController();
  const records: SimulatorCatalogRecord[] = [];
  sendUnary.mockImplementation(async (method: string) =>
    method === "simulator.catalog.read"
      ? { kind: "available", snapshot: { version: 1, records } }
      : { revision: 1, sessions: [], opening: [] },
  );
  world.remote = { ...remote, signal: cut.signal };
  const computer: ComputerClient = {
    account: null,
    pool: () => null,
    name: "Studio",
    remote: world.remote,
    tasks: async () => [],
    chats: async () => [],
    copies: () => null,
    open: () => {
      throw new Error("No thread.");
    },
    dispose: () => undefined,
  };
  cleanups.push(() => cut.abort());
  const start = () =>
    startOpening({
      computer,
      taskId: "task-1",
      hostId: "host-1",
      hostName: "Studio",
      target: {
        simulatorId: "udid-1",
        platform: "ios",
        name: "iPhone 16",
        version: "18.0",
      },
      instance,
    });
  return { records, start, computer };
}

const cleanups: (() => void)[] = [];

describe("startOpening", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetSimulatorPendingOpensForTests();
    world.toast.mockReset();
    world.hasCopies.mockReset().mockReturnValue(true);
    world.openSimulator.mockReset().mockResolvedValue(answer);
    world.release.mockReset();
    world.live = null;
    world.heard = () => undefined;
  });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.useRealTimers();
  });

  it("opens the answered device and drops the pending row once it is listed", async () => {
    const { records, start, computer } = setup("auto");
    const opening = start();
    await flush();
    expect(opening.get()).toMatchObject({
      kind: "open",
      connect: false,
      device: {
        hostId: "host-1",
        simulatorId: "udid-1",
        platform: "ios",
        name: "iPhone 16",
        instanceKey: "udid-1",
      },
    });
    expect(pendingOpens()).toMatchObject([{ sessionId: "session-1" }]);
    expect(world.release).not.toHaveBeenCalled();

    records.push(listedRecord);
    const { simulatorCatalog } = await import("../catalog");
    if (computer.remote === null) throw new Error("No connection.");
    simulatorCatalog(computer.remote, "task-1").refresh();
    await flush();
    expect(pendingOpens()).toEqual([]);
    expect(world.release).toHaveBeenCalled();
  });

  it("drops the pending row of a session that ended before it was listed", async () => {
    setup("auto").start();
    await flush();
    const [open] = pendingOpens();
    publish({ opening: [], sessions: [] });
    expect(pendingOpens()).toHaveLength(1);
    publish({
      opening: [],
      sessions: [
        {
          requestId: open?.requestId,
          sessionId: "session-1",
          instanceKey: "udid-1",
        },
      ],
    });
    publish({ opening: [], sessions: [] });
    expect(pendingOpens()).toEqual([]);
    expect(world.release).toHaveBeenCalled();
  });

  it("opens once when the stream shows the session before the answer", async () => {
    let finish: (value: typeof answer) => void = () => undefined;
    world.openSimulator.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const opening = setup("auto").start();
    const opened = vi.fn();
    opening.subscribe(opened);
    await flush();
    const [open] = pendingOpens();
    publish({
      opening: [],
      sessions: [
        {
          requestId: open?.requestId,
          sessionId: "session-1",
          instanceKey: "udid-1",
        },
      ],
    });
    finish(answer);
    await flush();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opening.get().kind).toBe("open");
  });

  it("fails when the answer is lost and the listed open stops", async () => {
    let lose: (error: Error) => void = () => undefined;
    world.openSimulator.mockReturnValue(
      new Promise((_resolve, reject) => {
        lose = reject;
      }),
    );
    const opening = setup("auto").start();
    await flush();
    const [open] = pendingOpens();
    publish({
      opening: [{ requestId: open?.requestId ?? "" }],
      sessions: [],
    });
    lose(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "No answer.",
        requestId: "request-1",
        method: "simulator.open",
        fatalDetails: null,
      }),
    );
    await flush();
    expect(opening.get().kind).toBe("waiting");
    publish({ opening: [], sessions: [] });
    expect(opening.get()).toEqual({
      kind: "failed",
      message: "Couldn't open iPhone 16.",
    });
    expect(pendingOpens()).toEqual([]);
  });

  it("fails at once when the computer refuses", async () => {
    world.openSimulator.mockRejectedValue(new Error("Refused."));
    const opening = setup("auto").start();
    await flush();
    expect(opening.get()).toEqual({
      kind: "failed",
      message: "Couldn't open the simulator.",
    });
    expect(pendingOpens()).toEqual([]);
  });

  it("refuses another copy on a computer that needs an update", async () => {
    world.hasCopies.mockReturnValue(false);
    const opening = setup("new").start();
    await flush();
    expect(opening.get()).toEqual({
      kind: "failed",
      message: "Studio needs an update before it can boot another copy.",
    });
    expect(world.openSimulator).not.toHaveBeenCalled();
  });

  it("hands anything else on an older computer to the screen to connect", async () => {
    world.hasCopies.mockReturnValue(false);
    const opening = setup("auto").start();
    await flush();
    expect(opening.get()).toMatchObject({
      kind: "open",
      connect: true,
      device: { instanceKey: null },
    });
    expect(world.openSimulator).not.toHaveBeenCalled();
    expect(pendingOpens()).toEqual([]);
  });

  it.each([
    { listening: false, toasts: 1 },
    { listening: true, toasts: 0 },
  ])(
    "toasts a failure $toasts times when listening is $listening",
    async ({ listening, toasts }) => {
      world.openSimulator.mockRejectedValue(new Error("Refused."));
      const opening = setup("auto").start();
      if (listening) opening.subscribe(() => undefined);
      await flush();
      expect(world.toast).toHaveBeenCalledTimes(toasts);
    },
  );
});
