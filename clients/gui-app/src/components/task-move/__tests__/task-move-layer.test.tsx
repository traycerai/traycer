import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import { useAuthStore } from "@/stores/auth/auth-store";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  baseMove,
  MOVE_ID,
  surroundingsOf,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import type {
  ChatMoveHostLineage,
  MovedChatOwners,
  MovedChatRecordPlacement,
} from "@/hooks/task-move/use-task-move-progress";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  chatMoveSwapKey,
  taskMoveInstanceKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";

const signIn = signalSource("user-me");
const harness = vi.hoisted(() => ({
  move: null as TaskMove | null,
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  parked: false,
  toast: vi.fn(),
  surroundingsSessionActive: [] as boolean[],
  placements: new Map<string, MovedChatRecordPlacement>(),
  hostLineage: new Map<string, ChatMoveHostLineage>(),
  placementsCalls: [] as Array<{
    readonly enabled: boolean;
    readonly owners: MovedChatOwners;
  }>,
}));
vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: vi.fn() }),
}));
vi.mock("@/lib/epics/epic-parking", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epics/epic-parking")>()),
  useEpicParked: () => harness.parked,
}));
vi.mock("@/hooks/task-move/use-task-move-progress", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/task-move/use-task-move-progress")
  >()),
  useTaskMove: () => harness.move,
  useTaskMoveSurroundings: (
    _epicId: string,
    _move: TaskMove | null,
    _started: unknown,
    sessionActive: boolean,
  ) => {
    harness.surroundingsSessionActive.push(sessionActive);
    return surroundingsOf({
      viewer: {
        userId: "user-me",
        adminOfEnvironmentIds: new Set(["env-acme"]),
      },
      names: new Map([
        ["user-alex", "Alex Rivera"],
        ["user-jordan", "Jordan Lee"],
        ["env-acme", "Acme"],
      ]),
    });
  },
  useMovedChatPlacements: (
    _taskId: string,
    enabled: boolean,
    owners: MovedChatOwners,
  ) => {
    harness.placementsCalls.push({ enabled, owners });
    return enabled
      ? {
          placements: harness.placements,
          hostLineage: harness.hostLineage,
          recordsLoaded: true,
        }
      : {
          placements: new Map(),
          hostLineage: new Map(),
          recordsLoaded: false,
        };
  },
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
  readCloudChatViewerId: () => "user-me",
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    auth: {
      taskMove: harness.taskMove,
      chosenSignIn: () => ({
        userId: "user-me",
        identityGeneration: 1,
        accountGeneration: 1,
        sessionFamily: "session-me",
      }),
      ...signIn.auth,
    },
  }),
}));
vi.mock("@/hooks/agent/use-stop-agent-on-host", () => ({
  useStopAgentOnHost: () => ({ mutate: vi.fn(), isPending: false }),
}));
const { TaskMoveControllerHost, TaskMoveHiddenBar, TaskMoveLayer } =
  await import("../task-move-moving");

function tree(queryClient: QueryClient, showSurface: boolean): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <button type="button">Outside</button>
      <div data-epic-shell-root="true" />
      <TaskMoveControllerHost />
      <TaskMoveHiddenBar epicId="task-1" />
      {showSurface ? <TaskMoveLayer epicId="task-1" /> : null}
    </QueryClientProvider>
  );
}
function moveIn(
  state: TaskMove["state"],
  endReason: TaskMove["endReason"],
): TaskMove {
  return baseMove({
    state,
    endReason,
    chats: [
      {
        chatId: "chat-1",
        state: state === "done" ? "rekeyed" : "pending",
        sourceHostId: "host-laptop",
      },
    ],
  });
}
function startedHere(): void {
  useTaskMoveDialogStore
    .getState()
    .showStarted({ taskId: "task-1", moveId: MOVE_ID, teamName: "Acme" });
}

beforeEach(() => {
  vi.useRealTimers();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTab("task-1", "Task 1");
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  startedHere();
  harness.move = null;
  harness.taskMove
    .mockReset()
    .mockResolvedValue({ kind: "move", move: null, startsAllowed: true });
  harness.parked = false;
  harness.toast.mockReset();
  harness.surroundingsSessionActive = [];
  harness.placements = new Map();
  harness.hostLineage = new Map();
  harness.placementsCalls = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskMoveDialogStore.getState().reset();
  const setup = useTaskMoveSetupStore.getState();
  useTaskMoveSetupStore.setState({
    ...setup,
    records: new Map(),
    dismissedKeys: new Set(),
  });
});

describe("task move progress layer", () => {
  it("opens the right review from the banner and removes its action when the request ends", () => {
    useTaskMoveDialogStore.getState().reset();
    const client = new QueryClient();
    harness.move = baseMove({
      state: "requested",
      from: { kind: "team", environmentId: "env-acme" },
      to: { kind: "personal", userId: "user-me" },
      requestedByUserId: "user-alex",
      expiresAt: Date.now() + 60000,
    });
    const view = render(tree(client, true));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(useTaskMoveDialogStore.getState().acceptTarget).toMatchObject({
      taskId: "task-1",
      moveId: MOVE_ID,
    });
    harness.move = {
      ...harness.move,
      state: "cancelled",
      endReason: "expired",
      expiresAt: null,
    };
    view.rerender(tree(client, true));
    expect(screen.getByTestId("task-move-request-bar").textContent).toBe(
      "The request expired. This task stays with Acme.",
    );
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
  });

  it.each(["preparing", "requested"] as const)(
    "only cancels the same unanswered request after reading %s",
    async (state) => {
      useTaskMoveDialogStore.getState().reset();
      harness.move = baseMove({
        state: "requested",
        from: { kind: "team", environmentId: "env-acme" },
        to: { kind: "personal", userId: "user-alex" },
        requestedByUserId: "user-me",
        expiresAt: null,
      });
      harness.taskMove.mockResolvedValue({
        kind: "move",
        move: { ...harness.move, state },
        startsAllowed: true,
      });
      const client = new QueryClient();
      useAuthStore.setState({ status: "signed-in" });
      client.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
        kind: "move",
        move: harness.move,
        startsAllowed: true,
      });
      render(tree(client, true));
      harness.taskMove.mockClear();
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
      });
      await waitFor(() =>
        expect(client.isFetching() + client.isMutating()).toBe(0),
      );
      expect(harness.taskMove.mock.calls[0]?.[0]).toMatchObject({ op: "get" });
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "cancel"),
      ).toHaveLength(state === "requested" ? 1 : 0);
    },
  );

  it("withdraws Review at the deadline while waiting for confirmation", async () => {
    vi.useFakeTimers();
    useTaskMoveDialogStore.getState().reset();
    harness.move = baseMove({
      state: "requested",
      from: { kind: "team", environmentId: "env-acme" },
      to: { kind: "personal", userId: "user-me" },
      requestedByUserId: "user-alex",
      expiresAt: Date.now() + 5000,
    });
    render(tree(new QueryClient(), true));
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    expect(screen.getByTestId("task-move-request-bar").textContent).toBe(
      "The deadline has passed.",
    );
  });

  it("debounces the moving dialog, so a fast completed move never flashes it", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    const client = new QueryClient();
    const view = render(tree(client, true));
    expect(screen.queryByRole("dialog")).toBeNull();
    harness.move = moveIn("done", "moved");
    view.rerender(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).toHaveBeenCalledTimes(1);
    expect(harness.toast).toHaveBeenCalledWith("Moved to Acme");
  });

  it("shows the moving dialog after the debounce for a slow move", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    render(tree(new QueryClient(), true));
    await act(() => vi.advanceTimersByTimeAsync(249));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(
      screen.getByRole("dialog", { name: "Move “this task”" }),
    ).toBeTruthy();
  });

  it.each([
    ["can hide", "preparing", true],
    ["cannot hide while undoing", "rolling_back", false],
  ] as const)("Escape %s", async (_description, state, hides) => {
    vi.useFakeTimers();
    harness.move = moveIn(state, null);
    render(tree(new QueryClient(), true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    if (hides) {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByTestId("task-move-hidden-bar")).toBeTruthy();
    } else {
      expect(document.activeElement).toBe(screen.getByRole("heading"));
      expect(screen.queryByTestId("task-move-hidden-bar")).toBeNull();
    }
  });

  it("ignores Escape from outside the task and hides from the task body", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    render(tree(new QueryClient(), true));
    await act(() => vi.advanceTimersByTimeAsync(250));

    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    fireEvent.keyDown(outside, {
      key: "Escape",
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByTestId("task-move-hidden-bar")).toBeNull();

    outside.blur();
    fireEvent.keyDown(document.body, {
      key: "Escape",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("task-move-hidden-bar")).toBeTruthy();
  });

  it("forgets a focused control after focus leaves the frame", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    const client = new QueryClient();
    const view = render(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    screen.getByRole("button", { name: "Cancel move" }).focus();
    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    outside.blur();
    harness.move = moveIn("committed", null);
    view.rerender(tree(client, true));
    expect(screen.queryByRole("button", { name: "Cancel move" })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("names other people's personal places and leaves an unknown side out of progress", async () => {
    vi.useFakeTimers();
    harness.move = baseMove({
      from: { kind: "personal", userId: "user-alex" },
    });
    const client = new QueryClient();
    const view = render(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const header = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-header"]');
    expect(header?.textContent).toContain("Alex Rivera");
    expect(header?.textContent).not.toContain("Personal");
    harness.move = baseMove({
      from: { kind: "unknown" },
      to: { kind: "personal", userId: "user-jordan" },
    });
    view.rerender(tree(client, true));
    expect(header?.textContent).toContain("Jordan Lee");
    expect(header?.textContent).not.toContain("Personal");
    expect(header?.querySelector("svg")).toBeNull();
  });

  it("returns focus to the title and announces handover in the same live strip", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    const client = new QueryClient();
    const view = render(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const liveStrip = () => {
      const strips = screen
        .getByRole("dialog")
        .querySelectorAll(
          '[aria-live="polite"]:not([data-testid="task-move-moved-count"])',
        );
      expect(strips).toHaveLength(1);
      return strips[0];
    };
    const strip = liveStrip();
    expect(strip.textContent).not.toContain("Finishing the move");
    const cancel = screen.getByRole("button", { name: "Cancel move" });
    cancel.focus();
    harness.move = moveIn("committed", null);
    view.rerender(tree(client, true));
    expect(screen.queryByRole("button", { name: "Cancel move" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading"));
    expect(liveStrip()).toBe(strip);
    expect(strip.textContent).toContain("Finishing the move");
  });

  it("shows the hidden bar only after Hide, hands focus to Show, and removes the bar on Show", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    const view = render(tree(new QueryClient(), true));
    screen.getByRole("button", { name: "Outside" }).focus();
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole("dialog")).toBeTruthy();
    const hide = screen.getByRole("button", { name: "Hide" });
    hide.focus();
    fireEvent.click(hide);
    expect(screen.getByTestId("task-move-hidden-bar")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.queryByTestId("task-move-hidden-bar")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    view.unmount();
  });

  it("preserves frozenTasks and completion handling across surface eviction and parking without reading parked sessions", () => {
    useTaskMoveSetupStore.getState().saveRecord({
      userId: "user-me",
      taskId: "task-1",
      moveId: MOVE_ID,
      destinationKind: "team",
      destinationEnvironmentId: "env-acme",
      destinationLabel: "Acme",
      targetHostId: "host-box",
      targetHostLabel: "Build box",
      targetIsSandbox: true,
      snapshot: { movingBots: [], secrets: [], mcpServers: [] },
    });
    harness.move = moveIn("preparing", null);
    harness.parked = true;
    const client = new QueryClient();
    const view = render(tree(client, true));
    expect(useTaskMoveDialogStore.getState().frozenTasks.has("task-1")).toBe(
      true,
    );

    // Simulate TopLevelTabHost 5-surface LRU evicting the epic's surface while tab stays open.
    harness.surroundingsSessionActive = [];
    harness.placementsCalls = [];
    view.rerender(tree(client, false));
    expect(useTaskMoveDialogStore.getState().frozenTasks.has("task-1")).toBe(
      true,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(new Set(harness.surroundingsSessionActive)).toEqual(
      new Set([false]),
    );
    expect(harness.placementsCalls.length).toBeGreaterThan(0);
    expect(
      harness.placementsCalls.every(
        (call) =>
          !call.enabled &&
          call.owners.taskFromOwner === "user-me" &&
          call.owners.destinationOwner === "env-acme",
      ),
    ).toBe(true);

    harness.move = moveIn("cancelled", "cancelled");
    view.rerender(tree(client, false));
    expect(useTaskMoveDialogStore.getState().frozenTasks.has("task-1")).toBe(
      false,
    );
    expect(
      useTaskMoveSetupStore
        .getState()
        .records.has(`user-me\ntask-1\n${MOVE_ID}`),
    ).toBe(false);
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });

  it("keys hidden moves and end notices by task and move", () => {
    const store = useTaskMoveDialogStore.getState();
    store.setMoveHidden("task-1", MOVE_ID, true);
    store.setMoveHidden("task-2", MOVE_ID, false);
    store.setMoveEnd("task-1", MOVE_ID, "told");
    store.setMoveEnd("task-2", MOVE_ID, "watched");
    expect(useTaskMoveDialogStore.getState().hiddenMoveIds).toEqual(
      new Set([taskMoveInstanceKey("task-1", MOVE_ID)]),
    );
    expect(useTaskMoveDialogStore.getState().moveEnds).toEqual(
      new Map([
        [taskMoveInstanceKey("task-1", MOVE_ID), "told"],
        [taskMoveInstanceKey("task-2", MOVE_ID), "watched"],
      ]),
    );
  });

  it("keeps third-owner tabs untouched when a cloud-copy move completes while parked, while swapping tagged fromOwner and pre-park lineage tabs", () => {
    const [tabId] = useEpicCanvasStore.getState().openTabOrder;
    expect(tabId).toBeTruthy();
    const open = (
      instanceId: string,
      hostId: string,
      ownerUserId: string | undefined,
    ) => {
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        id: "chat-1",
        instanceId,
        type: "chat",
        name: "Chat 1",
        hostId,
        ...(ownerUserId === undefined ? {} : { ownerUserId }),
      });
    };
    const tiles = () => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("expected canvas");
      return collectPanes(canvas.root).flatMap((pane) =>
        pane.tabInstanceIds.map((instanceId) => {
          const tile = canvas.tilesByInstanceId[instanceId];
          return tile?.type === "chat"
            ? `${tile.id}@${tile.hostId}#${tile.ownerUserId ?? "none"}`
            : "other";
        }),
      );
    };

    // Open observed foreign, unseen untagged third-owner, tagged third-owner, tagged fromOwner, and pre-park lineage tabs.
    open("stay-untagged", "host-staying", undefined);
    open("stay-unseen", "host-unseen-staying", undefined);
    open("stay-tagged", "host-staying-2", "user-staying");
    open("moved-tagged", "host-a0", "user-me");
    open("moved-prepark", "host-pre", undefined);

    // Observe lineage while preparing (unparked), then park BEFORE done arrives.
    harness.hostLineage = new Map([
      [
        "chat-1",
        {
          lineageHostIds: new Set(["host-pre"]),
          foreignHostIds: new Set(["host-staying"]),
        },
      ],
    ]);
    harness.move = baseMove({
      state: "preparing",
      endReason: null,
      targetHostId: "host-box",
      chats: [{ chatId: "chat-1", state: "pending", sourceHostId: null }],
    });
    const client = new QueryClient();
    const view = render(tree(client, false));
    expect(
      useTaskMoveDialogStore
        .getState()
        .chatMoveSwaps.get(chatMoveSwapKey("task-1", MOVE_ID, "chat-1")),
    ).toMatchObject({
      lineageHostIds: new Set(["host-pre"]),
      foreignHostIds: new Set(["host-staying"]),
    });

    harness.parked = true;
    harness.move = baseMove({
      state: "done",
      endReason: "moved",
      targetHostId: "host-box",
      chats: [
        {
          chatId: "chat-1",
          state: "rekeyed",
          sourceHostId: null,
          ownerEpoch: 2,
        },
      ],
    });
    view.rerender(tree(client, false));

    expect(tiles()).toEqual([
      "chat-1@host-staying#none",
      "chat-1@host-unseen-staying#none",
      "chat-1@host-staying-2#user-staying",
      "chat-1@host-box#env-acme",
    ]);
    view.unmount();
  });
});
