import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { TaskMoveSurroundings } from "@/lib/task-move/task-move-progress";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { warmChatSession } from "@/hooks/task-move/__tests__/warm-chat-session";

const harness = vi.hoisted(() => ({
  move: null as TaskMove | null,
  readAt: 1,
  switchedOff: false,
  surroundings: null as TaskMoveSurroundings | null,
  toast: vi.fn(),
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  nudge: vi.fn<(hostIds: ReadonlyArray<string>) => void>(),
  hostRequest: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: vi.fn() }),
}));

vi.mock("@/hooks/task-move/use-task-move-progress", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/task-move/use-task-move-progress")
  >()),
  useTaskMove: () => ({
    move: harness.move,
    readAt: harness.readAt,
    switchedOff: harness.switchedOff,
  }),
  useTaskMoveNudge: () => harness.nudge,
  useTaskMoveSurroundings: () => harness.surroundings,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: { taskMove: harness.taskMove } }),
}));

vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: () => ({ request: harness.hostRequest }),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

const { TaskMoveHiddenBar, TaskMoveLayer } =
  await import("../task-move-moving");
const { routeNotificationForHost } =
  await import("@/lib/notifications/payload");

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

function surroundingsOf(
  overrides: Partial<TaskMoveSurroundings>,
): TaskMoveSurroundings {
  return {
    toName: "Acme",
    agentTitles: new Map([["chat-1", "Find the p99 regression"]]),
    agentHosts: new Map([["chat-1", "host-laptop"]]),
    busyChatIds: new Set(),
    hostLabels: new Map([["host-box", "build-box-01"]]),
    names: new Map(),
    viewer: { userId: "user-me", adminOfEnvironmentIds: new Set() },
    plan: null,
    ...overrides,
  };
}

function moveIn(
  state: TaskMove["state"],
  overrides: Partial<TaskMove>,
): TaskMove {
  return {
    moveId: MOVE_ID,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state,
    endReason: state === "cancelled" ? "cancelled" : null,
    chats: [
      { chatId: "chat-1", state: state === "done" ? "rekeyed" : "pending" },
    ],
    folders: [],
    ...overrides,
  };
}

function tree(queryClient: QueryClient): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <div>
        <div data-epic-shell-root="true" />
        <TaskMoveHiddenBar epicId="task-1" />
        <TaskMoveLayer epicId="task-1" />
      </div>
    </QueryClientProvider>
  );
}

let queryClient: QueryClient;

function mount(): () => void {
  const view = render(tree(queryClient));
  return () => view.rerender(tree(queryClient));
}

function startedHere(): void {
  useTaskMoveDialogStore.getState().showStarted({
    taskId: "task-1",
    moveId: MOVE_ID,
    teamName: "Acme",
    plan: null,
  });
}

function writesSent(op: TaskMoveCall["op"]): ReadonlyArray<TaskMoveCall> {
  return harness.taskMove.mock.calls
    .map(([call]) => call)
    .filter((call) => call.op === op);
}

beforeEach(() => {
  queryClient = new QueryClient();
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  startedHere();
  harness.surroundings = surroundingsOf({});
  harness.move = null;
  harness.readAt = 1;
  harness.switchedOff = false;
  harness.toast.mockClear();
  harness.nudge.mockReset();
  harness.hostRequest.mockReset();
  harness.hostRequest.mockResolvedValue({});
  harness.taskMove.mockReset();
  harness.taskMove.mockResolvedValue({ kind: "move", move: null });
});

afterEach(() => {
  cleanup();
});

describe("TaskMoveLayer", () => {
  it("shows 'Moved to' once: a return to the task after Done shows nothing again", () => {
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    expect(screen.getByRole("dialog", { name: "Moving to Acme" })).toBeTruthy();

    harness.move = moveIn("done", {});
    rerender();
    screen.getByRole("button", { name: "Done" }).click();
    cleanup();

    // The person comes back to the task: the layer mounts again.
    mount();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("tells a cancel once, not again when the task is opened again", () => {
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    harness.move = moveIn("cancelled", {});
    rerender();
    expect(harness.toast).toHaveBeenCalledTimes(1);
    cleanup();

    mount();
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });

  it("blocks the task while a move runs, and shows a move found under way after the app reopened", () => {
    useTaskMoveDialogStore.setState({ started: null });
    harness.move = moveIn("preparing", {});
    mount();
    expect(screen.getByRole("dialog", { name: "Moving to Acme" })).toBeTruthy();
    const shell = document.querySelector("[data-epic-shell-root]");
    expect(shell?.hasAttribute("inert")).toBe(true);
  });

  it.each(["done", "cancelled"] as const)(
    "shows nothing and tells nothing for a move first read as %s",
    (state) => {
      useTaskMoveDialogStore.setState({ started: null });
      harness.move = moveIn(state, {});
      mount();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(harness.toast).not.toHaveBeenCalled();
    },
  );

  it("reads the moved task's lists again once when it is watched finishing, and nothing for another task", async () => {
    const own = [
      "host",
      "host-a",
      "epic.listChatRecords",
      { epicId: "task-1" },
    ];
    const other = [
      "host",
      "host-a",
      "epic.listChatRecords",
      { epicId: "task-2" },
    ];
    queryClient.setQueryData(own, {});
    queryClient.setQueryData(other, {});
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    harness.move = moveIn("done", {});
    rerender();
    await waitFor(() =>
      expect(queryClient.getQueryState(own)?.isInvalidated).toBe(true),
    );
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
    cleanup();

    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    // The remount's effects ran inside render: nothing was swapped or read.
    mount();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("toasts 'Moved to' instead of the final view when the move was hidden", () => {
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    useTaskMoveDialogStore.getState().setMoveHidden(MOVE_ID, true);
    harness.move = moveIn("done", {});
    rerender();
    expect(harness.toast).toHaveBeenCalledWith("Moved to Acme");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["cancelled", "Move cancelled. Everything is back as it was."],
    [
      "auto-cancelled",
      "The move stopped because it could not finish. Everything is back as it was.",
    ],
    ["declined", "Acme declined the move. Nothing changed."],
    ["expired", "The move request expired. Nothing changed."],
  ] as const)("tells a move that ended as %s with one line", (reason, line) => {
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    harness.move = moveIn("cancelled", { endReason: reason });
    rerender();
    expect(harness.toast).toHaveBeenCalledWith(line);
  });

  it("hides the dialog into a bar that names the progress, and Show brings it back and nudges", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const user = userEvent.setup();
    harness.move = moveIn("preparing", {});
    mount();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useTaskMoveDialogStore.getState().hiddenMoveIds.has(MOVE_ID)).toBe(
      true,
    );
    expect(screen.getByTestId("task-move-hidden-bar").textContent).toContain(
      "Moving to Acme · 0 of 1 agents",
    );
    harness.nudge.mockClear();

    vi.setSystemTime(Date.now() + 5_000);
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByRole("dialog", { name: "Moving to Acme" })).toBeTruthy();
    expect(harness.nudge).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("nudges the move's computers again every 5 seconds only while one owes a step, also in a window that did not start it, and every computer once when it is committed", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      useTaskMoveDialogStore.setState({ started: null });
      harness.move = moveIn("preparing", {});
      const rerender = mount();
      expect(harness.nudge).toHaveBeenCalledTimes(1);
      expect([...harness.nudge.mock.calls[0][0]].sort()).toEqual([
        "host-box",
        "host-laptop",
      ]);

      for (const waited of [2_000, 2_000]) {
        harness.readAt += 1;
        vi.setSystemTime(Date.now() + waited);
        rerender();
      }
      expect(harness.nudge).toHaveBeenCalledTimes(1);

      harness.readAt += 1;
      vi.setSystemTime(Date.now() + 2_000);
      rerender();
      expect(harness.nudge).toHaveBeenCalledTimes(2);
      expect(harness.nudge.mock.calls[1][0]).toEqual(["host-laptop"]);

      harness.move = moveIn("committed", {});
      harness.readAt += 1;
      vi.setSystemTime(Date.now() + 6_000);
      rerender();
      expect(harness.nudge).toHaveBeenCalledTimes(3);
      expect([...harness.nudge.mock.calls[2][0]].sort()).toEqual([
        "host-box",
        "host-laptop",
      ]);

      harness.readAt += 1;
      vi.setSystemTime(Date.now() + 60_000);
      rerender();
      expect(harness.nudge).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels with the move id and tells a refusal's sentence", async () => {
    const user = userEvent.setup();
    harness.taskMove.mockResolvedValue({
      kind: "refused",
      code: "CANCEL_NOT_ALLOWED",
    });
    harness.move = moveIn("preparing", {});
    mount();
    await user.click(screen.getByTestId("task-move-cancel"));
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith(
        "This move can't be cancelled now.",
      ),
    );
    expect(writesSent("cancel")[0]).toEqual({
      op: "cancel",
      body: { taskId: "task-1", moveId: MOVE_ID },
    });
  });

  it("offers Cancel only to those who may cancel, and never after the owner changed", () => {
    harness.move = moveIn("preparing", {});
    harness.surroundings = surroundingsOf({
      viewer: { userId: "user-other", adminOfEnvironmentIds: new Set() },
    });
    mount();
    expect(screen.queryByTestId("task-move-cancel")).toBeNull();
    cleanup();

    harness.surroundings = surroundingsOf({});
    harness.move = moveIn("committed", {});
    mount();
    expect(screen.queryByTestId("task-move-cancel")).toBeNull();
    expect(screen.getByText("Finishing the move")).toBeTruthy();
  });

  it("stops only an agent in a turn, on its own computer, then nudges", async () => {
    const user = userEvent.setup();
    harness.surroundings = surroundingsOf({
      busyChatIds: new Set(["chat-1"]),
    });
    harness.move = moveIn("preparing", {
      chats: [
        { chatId: "chat-1", state: "pending" },
        { chatId: "chat-2", state: "pending" },
      ],
    });
    mount();
    const stops = screen.getAllByRole("button", { name: "Stop now" });
    expect(stops).toHaveLength(1);
    await user.click(stops[0]);
    await waitFor(() => expect(harness.nudge).toHaveBeenCalled());
    expect(harness.hostRequest).toHaveBeenCalledWith("agent.stop", {
      epicId: "task-1",
      agentId: "chat-1",
      cascade: false,
    });
  });

  it.each([
    ["Move it without code", "without-code"],
    ["Try again", "retry"],
  ] as const)(
    "sends the folder problem answer '%s' with the folder's computer and path",
    async (button, answer) => {
      const user = userEvent.setup();
      harness.move = moveIn("preparing", {
        folders: [
          {
            sourceHostId: "host-laptop",
            folderPath: "/code/checkout-api",
            workspacePath: "/code/checkout-api",
            repo: null,
            branch: null,
            state: "failed",
          },
        ],
      });
      mount();
      await user.click(screen.getByRole("button", { name: button }));
      await waitFor(() => expect(harness.nudge).toHaveBeenCalled());
      expect(writesSent("problem")[0]).toEqual({
        op: "problem",
        body: {
          taskId: "task-1",
          moveId: MOVE_ID,
          sourceHostId: "host-laptop",
          folderPath: "/code/checkout-api",
          answer,
        },
      });
    },
  );
});

describe("a move step that is taking long", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the agents still being saved after two minutes, and drops the line once they advance", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    harness.surroundings = surroundingsOf({
      hostLabels: new Map([
        ["host-box", "build-box-01"],
        ["host-laptop", "MacBook Pro"],
      ]),
    });
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    expect(screen.queryByTestId("task-move-slow")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    });
    expect(screen.getByTestId("task-move-slow").textContent).toBe(
      "Still saving “Find the p99 regression” from MacBook Pro. If that computer is off or offline, turn it on, or cancel.",
    );

    harness.move = moveIn("preparing", {
      chats: [{ chatId: "chat-1", state: "copying" }],
    });
    rerender();
    await waitFor(() =>
      expect(screen.queryByTestId("task-move-slow")).toBeNull(),
    );
  });

  it("says a long undo is taking longer than usual", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    harness.move = moveIn("rolling_back", {});
    mount();
    expect(screen.queryByTestId("task-move-slow")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    });
    expect(screen.getByTestId("task-move-slow").textContent).toBe(
      "This is taking longer than usual. You can use your other tasks; this one opens again when it is done.",
    );
  });

  it("says finishing is taking long once every agent arrived and the move is not done after two minutes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    harness.move = moveIn("preparing", {
      chats: [{ chatId: "chat-1", state: "adopted" }],
    });
    mount();
    expect(screen.queryByTestId("task-move-slow")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    });
    expect(screen.getByTestId("task-move-slow").textContent).toBe(
      "Finishing is taking longer than usual. You can wait, or cancel the move.",
    );
  });

  it("counts a slow finish from the last folder settling, and says nothing while a folder is being brought or waits for the person", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const folder = {
      sourceHostId: "host-laptop",
      folderPath: "/code/checkout-api",
      workspacePath: "/code/checkout-api",
      repo: null,
      branch: null,
    };
    harness.move = moveIn("preparing", {
      chats: [{ chatId: "chat-1", state: "adopted" }],
      folders: [{ ...folder, state: "packed" }],
    });
    const rerender = mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    });
    expect(screen.queryByTestId("task-move-slow")).toBeNull();

    harness.move = moveIn("preparing", {
      chats: [{ chatId: "chat-1", state: "adopted" }],
      folders: [{ ...folder, state: "failed" }],
    });
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    });
    expect(screen.queryByTestId("task-move-slow")).toBeNull();

    harness.move = moveIn("preparing", {
      chats: [{ chatId: "chat-1", state: "adopted" }],
      folders: [{ ...folder, state: "skipped" }],
    });
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90 * 1000);
    });
    expect(screen.queryByTestId("task-move-slow")).toBeNull();

    // The minute clock may show it up to a minute late.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90 * 1000);
    });
    expect(screen.getByTestId("task-move-slow").textContent).toBe(
      "Finishing is taking longer than usual. You can wait, or cancel the move.",
    );
  });

  it("offers no cancel on a long finish once the move is committed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    harness.move = moveIn("committed", {
      chats: [{ chatId: "chat-1", state: "rekeyed" }],
    });
    mount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    });
    expect(screen.getByTestId("task-move-slow").textContent).toBe(
      "Finishing is taking longer than usual.",
    );
  });
});

describe("connector threads a move paused", () => {
  function finish(
    to: TaskMove["to"],
    pausedThreads: TaskMove["pausedThreads"],
    viewerId: string,
  ): void {
    harness.surroundings = surroundingsOf({
      agentTitles: new Map([
        ["chat-1", "Find the p99 regression"],
        ["chat-2", "Bisect deploys"],
        ["chat-3", "Write the summary"],
      ]),
      viewer: { userId: viewerId, adminOfEnvironmentIds: new Set() },
    });
    harness.move = moveIn("preparing", { to });
    const rerender = mount();
    harness.move = moveIn("done", { to, pausedThreads });
    rerender();
  }

  it("names each paused thread by its agent, joins agents of one service, and skips an agent the viewer cannot see", () => {
    finish(
      { kind: "team", environmentId: "env-acme" },
      [
        { chatId: "chat-1", provider: "slack" },
        { chatId: "chat-2", provider: "slack" },
        { chatId: "chat-hidden", provider: "slack" },
        { chatId: "chat-3", provider: "jira" },
        { chatId: "chat-2", provider: "unknown" },
      ],
      "user-me",
    );
    expect(
      [...screen.getByTestId("task-move-paused").querySelectorAll("p")].map(
        (line) => line.textContent,
      ),
    ).toEqual([
      "The Slack threads for “Find the p99 regression” and “Bisect deploys” are paused. Acme has not connected that Slack workspace, or not that channel.",
      "The Jira issue for “Write the summary” is paused. A Jira site connects to one owner at a time.",
      "A connected thread for “Bisect deploys” is paused.",
    ]);
  });

  it("tells the person who took the task that they have not connected the workspace", () => {
    finish(
      { kind: "personal", userId: "user-dana" },
      [{ chatId: "chat-1", provider: "slack" }],
      "user-dana",
    );
    expect(screen.getByTestId("task-move-paused").textContent).toBe(
      "The Slack thread for “Find the p99 regression” is paused. You have not connected that Slack workspace, or not that channel.",
    );
  });

  it("says nothing when the server names no paused thread", () => {
    finish({ kind: "team", environmentId: "env-acme" }, undefined, "user-me");
    expect(screen.getByRole("dialog", { name: "Moved to Acme" })).toBeTruthy();
    expect(screen.queryByTestId("task-move-paused")).toBeNull();
  });
});

describe("a request waiting on the task", () => {
  const request = (): TaskMove =>
    moveIn("requested", {
      from: { kind: "team", environmentId: "env-acme" },
      to: { kind: "personal", userId: "user-dana" },
      targetHostId: null,
      chats: [],
    });

  it("shows its line without freezing, and a source Admin cancels it by its move id", async () => {
    harness.move = request();
    harness.surroundings = surroundingsOf({
      toName: "Dana Whitfield",
      names: new Map([
        ["env-acme", "Acme Platform"],
        ["user-dana", "Dana Whitfield"],
      ]),
      viewer: {
        userId: "user-me",
        adminOfEnvironmentIds: new Set(["env-acme"]),
      },
    });
    const user = userEvent.setup();
    mount();
    expect(
      (await screen.findByTestId("task-move-request-bar")).textContent,
    ).toContain(
      "Waiting for Dana Whitfield to accept. Requests expire after 7 days.",
    );
    expect(screen.queryByTestId("task-move-layer")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel request" }));
    await waitFor(() =>
      expect(writesSent("cancel").at(0)?.body).toEqual({
        taskId: "task-1",
        moveId: MOVE_ID,
      }),
    );
  });

  it("opens the request for the member asked", async () => {
    harness.move = request();
    harness.surroundings = surroundingsOf({
      names: new Map([["env-acme", "Acme Platform"]]),
      viewer: { userId: "user-dana", adminOfEnvironmentIds: new Set() },
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Open request" }),
    );
    expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual({
      taskId: "task-1",
      moveId: MOVE_ID,
      taskTitle: null,
      atOverview: false,
    });
  });
});

describe("a move the server stops answering because moving was switched off", () => {
  const own = ["host", "host-a", "epic.listChatRecords", { epicId: "task-1" }];

  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("ends the move it was following once: reads the lists, swaps the tabs of a committed move, clears the freeze and says so in a toast", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "chat-1",
        instanceId: "inst-old",
        type: "chat",
        name: "Find the p99 regression",
        hostId: "host-laptop",
      }),
    );
    queryClient.setQueryData(own, {});
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    harness.move = moveIn("committed", {
      chats: [{ chatId: "chat-1", state: "rekeyed" }],
    });
    harness.surroundings = surroundingsOf({
      agentHosts: new Map([["chat-1", "host-laptop"]]),
    });
    rerender();
    expect(useTaskMoveDialogStore.getState().frozenTasks.has("task-1")).toBe(
      true,
    );

    harness.move = null;
    harness.switchedOff = true;
    harness.surroundings = surroundingsOf({
      agentHosts: new Map([["chat-1", "host-box"]]),
    });
    rerender();

    await waitFor(() =>
      expect(queryClient.getQueryState(own)?.isInvalidated).toBe(true),
    );
    expect(harness.toast).toHaveBeenCalledTimes(1);
    expect(harness.toast).toHaveBeenCalledWith("Moved to Acme");
    expect(useTaskMoveDialogStore.getState().frozenTasks.has("task-1")).toBe(
      false,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    const state = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (state === undefined) throw new Error("expected the task's canvas");
    expect(
      Object.values(state.tilesByInstanceId).map((tile) => tile?.hostId),
    ).toEqual(["host-box"]);

    rerender();
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });

  it("swaps nothing for a move that had not committed, but still reads the lists", async () => {
    queryClient.setQueryData(own, {});
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    harness.move = null;
    harness.switchedOff = true;
    rerender();
    await waitFor(() =>
      expect(queryClient.getQueryState(own)?.isInvalidated).toBe(true),
    );
    expect(harness.toast).toHaveBeenCalledWith("The move ended.");
  });

  it("reads the lists of a move first read as done by a window that did not watch it", async () => {
    useTaskMoveDialogStore.setState({ started: null });
    queryClient.setQueryData(own, {});
    harness.move = moveIn("done", {});
    mount();
    await waitFor(() =>
      expect(queryClient.getQueryState(own)?.isInvalidated).toBe(true),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).not.toHaveBeenCalled();
  });
});

describe("a moved agent opened later on its old computer", () => {
  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("moves a tab a notification from before the move reopened on the old computer, and ends its session there", () => {
    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTab("task-1", "Task");
    const oldTile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-old",
      type: "chat",
      name: "Find the p99 regression",
      hostId: "host-laptop",
    });
    canvas.openTileInTab(tabId, oldTile);
    const pane = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
    if (pane?.kind !== "pane") throw new Error("expected one pane");
    canvas.closeCanvasTab(tabId, pane.id, oldTile.instanceId);
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    harness.move = moveIn("done", {});
    harness.surroundings = surroundingsOf({
      agentHosts: new Map([["chat-1", "host-box"]]),
    });
    rerender();
    warmChatSession("chat-1", "host-laptop");

    act(() => {
      routeNotificationForHost(
        vi.fn(),
        { kind: "chat", epicId: "task-1", chatId: "chat-1" },
        1_000,
        { originHostId: "host-laptop", effectiveHostId: "host-laptop" },
      );
    });

    const state = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (state === undefined) throw new Error("expected the task's canvas");
    expect(
      collectPanes(state.root).flatMap((each) =>
        each.tabInstanceIds.map((instanceId) => {
          const tile = state.tilesByInstanceId[instanceId];
          return `${tile?.id}@${tile?.hostId}`;
        }),
      ),
    ).toEqual(["chat-1@host-box"]);
    expect(
      __getChatSessionRegistryForTests().peek(
        "task-1",
        "chat-1",
        "host-laptop",
      ),
    ).toBeNull();
  });

  function chatTilesOf(tabId: string): ReadonlyArray<string> {
    const state = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (state === undefined) throw new Error("expected the task's canvas");
    return collectPanes(state.root).flatMap((each) =>
      each.tabInstanceIds.map((instanceId) => {
        const tile = state.tilesByInstanceId[instanceId];
        return `${tile?.id}@${tile?.hostId}`;
      }),
    );
  }

  function openOn(tabId: string, hostId: string, instanceId: string): void {
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "chat-1",
        instanceId,
        type: "chat",
        name: "Find the p99 regression",
        hostId,
      }),
    );
  }

  it("leaves a tile the person opened on another computer after the move, also when the task's records change", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    harness.move = moveIn("preparing", {});
    const rerender = mount();
    harness.move = moveIn("done", {});
    harness.surroundings = surroundingsOf({
      agentHosts: new Map([["chat-1", "host-box"]]),
    });
    rerender();
    openOn(tabId, "host-mini", "inst-mini");
    // Any record or title change rebuilds the task's surroundings.
    harness.surroundings = surroundingsOf({
      agentTitles: new Map([["chat-1", "Renamed"]]),
      agentHosts: new Map([["chat-1", "host-box"]]),
    });
    rerender();
    expect(chatTilesOf(tabId)).toEqual(["chat-1@host-mini"]);
  });
});
