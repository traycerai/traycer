import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  TaskMove,
  TaskMovePlace,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { useTaskMovesToldStore } from "@/stores/task-move/task-move-told-store";

const TASK = "task-1";
const COMPUTER = "host-team";
const OLD_TEAM: TaskMovePlace = { kind: "team", environmentId: "env-old" };
const NEW_TEAM: TaskMovePlace = { kind: "team", environmentId: "env-new" };
const PERSON: TaskMovePlace = { kind: "personal", userId: "user-me" };

const harness = vi.hoisted(() => ({
  served: true,
  servedListeners: new Set<() => void>(),
  teamOwned: true,
  move: null as TaskMove | null,
  askMove: vi.fn(),
  askPlace: vi.fn(),
  canOpen: vi.fn(),
  takesOver: true,
  awayFrom: null as string | null,
  controllerListeners: new Set<() => void>(),
  follow: vi.fn(),
  back: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: harness.toast }));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
  readCloudChatViewerId: () => "user-me",
}));
vi.mock("@/stores/auth/auth-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/auth/auth-store")>()),
  authorizesCloudCapability: () => true,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: { taskMove: harness.askMove } }),
}));
vi.mock("@/hooks/task-move/use-task-move-progress", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePeekedEpicState: () =>
      useSyncExternalStore(
        (listener) => {
          harness.servedListeners.add(listener);
          return () => harness.servedListeners.delete(listener);
        },
        () => harness.served,
      ),
  };
});
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: (hostId: string) => ({ hostId }),
  }),
);
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    isTeamComputer: () => harness.teamOwned,
  }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => null,
}));
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: () => ({ requestWithSignal: harness.askPlace }),
}));
vi.mock("@/lib/epics/viewer-can-open-task", () => ({
  viewerCanOpenTask: harness.canOpen,
}));
vi.mock("@/lib/registries/epic-session-controller", () => {
  const controller = {
    subscribe: (listener: () => void) => {
      harness.controllerListeners.add(listener);
      return () => harness.controllerListeners.delete(listener);
    },
    readEpicHostId: () => COMPUTER,
    readMovedAwayFrom: () => harness.awayFrom,
    followMovedTask: harness.follow,
    movedTaskIsBack: harness.back,
  };
  return { getEpicSessionController: () => controller };
});

const { useFollowMovedTask } = await import("../use-follow-moved-task");

function setAwayFrom(hostId: string | null): void {
  harness.awayFrom = hostId;
  for (const listener of [...harness.controllerListeners]) listener();
}

function setServed(served: boolean): void {
  act(() => {
    harness.served = served;
    for (const listener of [...harness.servedListeners]) listener();
  });
}

/** In steps, since `act` draws only once each one is over. */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 1_000)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(left, 1_000));
    });
  // What the last step answered.
  for (let round = 0; round < 5; round += 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
}

function doneMove(from: TaskMovePlace, to: TaskMovePlace, id: string) {
  return baseMove({ state: "done", endReason: "moved", from, to, moveId: id });
}

function openWindow() {
  const client = new QueryClient();
  const wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
  return renderHook(() => useFollowMovedTask(TASK, "New team"), { wrapper });
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  useTaskMoveDialogStore.getState().reset();
  useTaskMovesToldStore.setState(useTaskMovesToldStore.getInitialState(), true);
  harness.served = true;
  harness.teamOwned = true;
  harness.move = null;
  harness.takesOver = true;
  harness.awayFrom = null;
  for (const mock of [
    harness.askMove,
    harness.askPlace,
    harness.canOpen,
    harness.follow,
    harness.back,
    harness.toast,
  ])
    mock.mockReset();
  harness.askMove.mockImplementation(() =>
    Promise.resolve({
      kind: "move",
      move: harness.move,
      startsAllowed: true,
    }),
  );
  harness.askPlace.mockResolvedValue({
    environment: { environmentId: "env-old" },
  });
  harness.canOpen.mockResolvedValue(true);
  harness.follow.mockImplementation((_epicId: string, hostId: string) => {
    if (harness.takesOver) setAwayFrom(hostId);
    return harness.takesOver;
  });
  harness.back.mockImplementation(() => setAwayFrom(null));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useTaskMoveDialogStore.getState().reset();
});

describe("a team computer that does not serve the task", () => {
  it("asks nothing in a break under five seconds", async () => {
    openWindow();
    setServed(false);
    await pass(4_900);
    setServed(true);
    await pass(120_000);
    expect(harness.askMove).not.toHaveBeenCalled();
  });

  it("asks once in a break without a move, once a minute at most, and changes nothing", async () => {
    openWindow();
    setServed(false);
    await pass(5_000);
    expect(harness.askMove).toHaveBeenCalledTimes(1);
    await pass(30_000);
    expect(harness.askMove).toHaveBeenCalledTimes(1);
    // Back and away again within the minute.
    setServed(true);
    await pass(1_000);
    setServed(false);
    await pass(20_000);
    expect(harness.askMove).toHaveBeenCalledTimes(1);
    await pass(180_000);
    expect(harness.askMove.mock.calls.length).toBeLessThanOrEqual(5);
    expect(harness.askMove.mock.calls.length).toBeGreaterThan(1);
    expect(harness.follow).not.toHaveBeenCalled();
    expect(harness.askPlace).not.toHaveBeenCalled();
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("asks nothing where the computer is not a team's", async () => {
    harness.teamOwned = false;
    openWindow();
    setServed(false);
    await pass(120_000);
    expect(harness.askMove).not.toHaveBeenCalled();
  });

  it("goes on elsewhere once the task has moved away, and says so once", async () => {
    harness.move = doneMove(OLD_TEAM, NEW_TEAM, "move-1");
    openWindow();
    setServed(false);
    await pass(5_000);
    expect(harness.follow).toHaveBeenCalledExactlyOnceWith(TASK, COMPUTER);
    expect(harness.toast).toHaveBeenCalledExactlyOnceWith("Moved to New team");
    await pass(300_000);
    expect(harness.follow).toHaveBeenCalledTimes(1);
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });

  it("goes on where the task became a person's own", async () => {
    harness.move = doneMove(OLD_TEAM, PERSON, "move-1");
    openWindow();
    setServed(false);
    await pass(5_000);
    expect(harness.follow).toHaveBeenCalledExactlyOnceWith(TASK, COMPUTER);
  });

  it("stays where this app does not know the place", async () => {
    harness.move = doneMove(OLD_TEAM, { kind: "unknown" }, "move-1");
    openWindow();
    setServed(false);
    await pass(65_000);
    expect(harness.askMove).toHaveBeenCalled();
    expect(harness.follow).not.toHaveBeenCalled();
  });

  it("does not say it again after a restart", async () => {
    harness.move = doneMove(OLD_TEAM, NEW_TEAM, "move-1");
    const view = openWindow();
    setServed(false);
    await pass(5_000);
    view.unmount();
    setAwayFrom(null);
    openWindow();
    await pass(5_000);
    expect(harness.follow).toHaveBeenCalledTimes(2);
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the task is still in the computer's team", NEW_TEAM, OLD_TEAM, true],
    ["the person cannot open the task", OLD_TEAM, NEW_TEAM, false],
  ])("stays where %s", async (_why, from, to, canOpen) => {
    harness.move = doneMove(from, to, "move-1");
    harness.canOpen.mockResolvedValue(canOpen);
    openWindow();
    setServed(false);
    await pass(65_000);
    expect(harness.askPlace).toHaveBeenCalled();
    expect(harness.follow).not.toHaveBeenCalled();
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("stays while the cloud does not say whose computer it is", async () => {
    harness.move = doneMove(OLD_TEAM, NEW_TEAM, "move-1");
    harness.askPlace.mockRejectedValue(new Error("no answer"));
    openWindow();
    setServed(false);
    await pass(65_000);
    expect(harness.follow).not.toHaveBeenCalled();
  });

  it("tries a switch that failed again with the next answer, not at once", async () => {
    harness.move = doneMove(OLD_TEAM, NEW_TEAM, "move-1");
    openWindow();
    setServed(false);
    await pass(5_000);
    expect(harness.follow).toHaveBeenCalledTimes(1);
    act(() => setAwayFrom(null));
    await pass(50_000);
    expect(harness.follow).toHaveBeenCalledTimes(1);
    await pass(15_000);
    expect(harness.follow).toHaveBeenCalledTimes(2);
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });

  it("goes back once a newer move ends at the computer's team", async () => {
    harness.move = doneMove(OLD_TEAM, NEW_TEAM, "move-1");
    openWindow();
    setServed(false);
    await pass(5_000);
    harness.move = baseMove({
      state: "preparing",
      endReason: null,
      from: NEW_TEAM,
      to: OLD_TEAM,
      moveId: "move-2",
    });
    await pass(60_000);
    expect(harness.back).not.toHaveBeenCalled();
    // A move that runs is asked about every two seconds.
    harness.move = doneMove(NEW_TEAM, OLD_TEAM, "move-2");
    await pass(2_100);
    expect(harness.back).toHaveBeenCalledExactlyOnceWith(TASK);
    expect(harness.toast).toHaveBeenCalledTimes(2);
  });

  it("stays away when a move back is cancelled", async () => {
    harness.move = doneMove(OLD_TEAM, NEW_TEAM, "move-1");
    openWindow();
    setServed(false);
    await pass(5_000);
    harness.move = baseMove({
      state: "cancelled",
      endReason: "cancelled",
      from: NEW_TEAM,
      to: OLD_TEAM,
      moveId: "move-2",
    });
    await pass(65_000);
    expect(harness.back).not.toHaveBeenCalled();
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });

  it("follows while the new owner has only asked someone to take the task", async () => {
    harness.move = baseMove({
      state: "requested",
      endReason: null,
      from: NEW_TEAM,
      to: PERSON,
      moveId: "move-2",
    });
    openWindow();
    setServed(false);
    await pass(65_000);
    expect(harness.askMove).toHaveBeenCalled();
    expect(harness.follow).toHaveBeenCalled();
  });

  it("stays in a short break where a person's own shared task never moved: the move was cancelled", async () => {
    harness.move = baseMove({
      state: "cancelled",
      endReason: "cancelled",
      from: PERSON,
      to: OLD_TEAM,
      moveId: "move-1",
    });
    openWindow();
    setServed(false);
    await pass(6_000);
    setServed(true);
    expect(harness.follow).not.toHaveBeenCalled();
  });
});
