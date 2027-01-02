import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMoveSetupStripActions } from "../task-move-setup-strip";
import type { TaskMovePostMoveSetupModel } from "@/lib/task-move/task-move-dependencies";
import {
  baseMove,
  INPUTS,
  MOVE_ID,
  surroundingsOf,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
} from "@/lib/task-move/task-move-facts";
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
import { useAuthStore } from "@/stores/auth/auth-store";
import { agentMutationKeys } from "@/lib/query-keys";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import {
  clearWindowMoves,
  rememberedMove,
} from "@/stores/task-move/task-move-window";

const signIn = signalSource("user-me");

const harness = vi.hoisted(() => ({
  move: null as TaskMove | null,
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  parked: false,
  offlineHostIds: new Set<string>(),
  onlineHostIds: new Set<string>(),
  busyChatIds: new Set<string>(),
  stoppableChatIds: new Set<string>(),
  justEndedChatIds: new Set<string>(),
  stop: vi.fn<
    (variables: {
      hostId: string;
      epicId: string;
      agentId: string;
      cascade: boolean;
    }) => Promise<unknown>
  >(),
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
vi.mock(
  "@/components/task-move/task-move-setup-strip",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-move/task-move-setup-strip")
    >()),
    TaskMoveSetup: (props: {
      readonly render: (
        model: TaskMovePostMoveSetupModel,
        actions: TaskMoveSetupStripActions,
        destinationLabel: string,
      ) => ReactNode;
    }) =>
      props.render(
        {
          items: [
            {
              kind: "physical-secret",
              id: "key",
              key: "API_KEY",
              hostLabel: "Build node",
              primaryChatId: "c-api",
              bots: [{ chatId: "c-api", title: "API", appearance: null }],
            },
          ],
          unavailableNote: null,
          summaryText: "",
        },
        {
          onOpenSecrets: vi.fn(),
          onOpenConnectors: vi.fn(),
          onOpenBot: vi.fn(),
          onOpenBotSettings: vi.fn(),
          onDismiss: vi.fn(),
        },
        "Acme",
      ),
  }),
);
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
    return {
      ...surroundingsOf({
        viewer: {
          userId: "user-me",
          adminOfEnvironmentIds: new Set(["env-origin"]),
        },
        names: new Map([
          ["env-origin", "Origin team"],
          ["user-alex", "Alex Rivera"],
          ["user-jordan", "Jordan Lee"],
        ]),
        hostLabels: new Map([
          ["host-laptop", "Work MacBook Pro"],
          ["host-move-source", "Move source"],
        ]),
      }),
      offlineHostIds: harness.offlineHostIds,
      onlineHostIds: harness.onlineHostIds,
      busyChatIds: harness.busyChatIds,
      stoppableChatIds: harness.stoppableChatIds,
      canStopNow: (chatId: string) =>
        harness.stoppableChatIds.has(chatId) &&
        harness.busyChatIds.has(chatId) &&
        !harness.justEndedChatIds.has(chatId),
      localSources: [],
    };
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
  useStopAgentOnHost: () =>
    useMutation({
      mutationKey: agentMutationKeys.stop(),
      mutationFn: (variables: Parameters<typeof harness.stop>[0]) =>
        harness.stop(variables),
    }),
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
function matchedEndMove(
  state: TaskMove["state"],
  endReason: TaskMove["endReason"],
): TaskMove {
  return baseMove({
    state,
    endReason,
    chats: [
      {
        chatId: "c-api",
        state: state === "done" ? "rekeyed" : "pending",
        sourceHostId: "host-laptop",
      },
    ],
  });
}
function startedHere(): void {
  useTaskMoveDialogStore.getState().showStarted({
    viewerId: "user-me",
    taskId: "task-1",
    moveId: MOVE_ID,
    teamName: "Acme",
  });
}

function captureStart(): void {
  useTaskMoveDialogStore.getState().captureStart({
    viewerId: "user-me",
    taskId: "task-1",
    moveId: MOVE_ID,
    taskTitle: "Task 1",
    facts: buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES),
  });
}

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  vi.useRealTimers();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTab("task-1", "Task 1");
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  startedHere();
  harness.move = null;
  harness.parked = false;
  harness.offlineHostIds = new Set();
  harness.onlineHostIds = new Set();
  harness.busyChatIds = new Set();
  harness.stoppableChatIds = new Set();
  harness.justEndedChatIds = new Set();
  harness.stop.mockReset().mockResolvedValue(undefined);
  harness.taskMove.mockReset();
  harness.taskMove.mockResolvedValue({
    kind: "move",
    move: null,
    startsAllowed: true,
  });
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
      from: { kind: "team", environmentId: "env-origin" },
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
      "The request expired. This task stays with Origin team.",
    );
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
  });

  it.each([
    "preparing",
    "requested",
    "unavailable",
    "interrupted",
    "renamed",
  ] as const)(
    "only cancels the same unanswered request after reading %s",
    async (state) => {
      useTaskMoveDialogStore.getState().reset();
      harness.move = baseMove({
        state: "requested",
        from: { kind: "team", environmentId: "env-origin" },
        to: { kind: "personal", userId: "user-alex" },
        requestedByUserId: "user-me",
        expiresAt: null,
      });
      harness.taskMove.mockResolvedValue({
        kind: "move",
        move: { ...harness.move, state },
        startsAllowed: true,
      });
      if (state === "unavailable")
        harness.taskMove.mockResolvedValue({ kind: "unavailable" });
      const read = Promise.withResolvers<unknown>();
      if (state === "interrupted" || state === "renamed")
        harness.taskMove.mockReturnValueOnce(read.promise);
      const client = new QueryClient();
      client.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
        kind: "move",
        move: harness.move,
        startsAllowed: true,
      });
      render(tree(client, true));
      harness.taskMove.mockClear();
      act(() => {
        const button = screen.getByRole("button", { name: "Cancel request" });
        button.click();
        if (state === "requested") button.click();
      });
      if (state === "renamed") {
        const store = useTaskMoveDialogStore.getState();
        const waiting = store.requests.get("task-1");
        if (!waiting) throw new Error("Missing request");
        act(() =>
          store.setTaskRequest("task-1", {
            ...waiting,
            teamName: "Updated team",
          }),
        );
        read.resolve({ kind: "move", move: harness.move, startsAllowed: true });
      }
      if (state === "interrupted") {
        await act(() =>
          client.cancelQueries({
            queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
          }),
        );
        read.resolve({
          kind: "move",
          move: { ...harness.move, state: "preparing" },
          startsAllowed: true,
        });
      }
      await waitFor(() =>
        expect(client.isFetching() + client.isMutating()).toBe(0),
      );
      expect(harness.taskMove.mock.calls[0]?.[0]).toMatchObject({ op: "get" });
      if (state === "unavailable")
        expect(harness.toast).toHaveBeenCalledWith(
          "Couldn't check the request. Try again.",
        );
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "cancel"),
      ).toHaveLength(state === "requested" || state === "renamed" ? 1 : 0);
    },
  );

  it("retains the source for setup after the sender cancels without a banner", () => {
    useTaskMoveDialogStore.getState().reset();
    harness.move = baseMove({
      state: "cancelled",
      endReason: "cancelled",
      from: { kind: "team", environmentId: "env-beta" },
      to: { kind: "personal", userId: "user-alex" },
      requestedByUserId: "user-me",
    });
    render(tree(new QueryClient(), true));
    expect(screen.queryByTestId("task-move-request-bar")).toBeNull();
    expect(
      useTaskMoveDialogStore.getState().requests.get("task-1"),
    ).toMatchObject({ sourceEnvironmentId: "env-beta", action: "closed" });
  });

  it("withdraws Review at the deadline while waiting for confirmation", async () => {
    vi.useFakeTimers();
    useTaskMoveDialogStore.getState().reset();
    harness.move = baseMove({
      state: "requested",
      from: { kind: "team", environmentId: "env-origin" },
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
    harness.move = matchedEndMove("done", "moved");
    view.rerender(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).toHaveBeenCalledTimes(1);
    expect(harness.toast).toHaveBeenCalledWith("Moved to Acme");
  });

  it("shows the moving dialog after the debounce for a slow move", async () => {
    vi.useFakeTimers();
    harness.move = matchedEndMove("preparing", null);
    render(tree(new QueryClient(), true));
    await act(() => vi.advanceTimersByTimeAsync(249));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(
      screen.getByRole("dialog", { name: "Moving “this task”" }),
    ).toBeTruthy();
  });

  it("keeps progress behind the same task's open review until the review closes", async () => {
    vi.useFakeTimers();
    const target = {
      taskId: "task-1",
      taskTitle: "this task",
      environmentId: "env-acme",
      teamName: "Acme",
    };
    const dialogs = useTaskMoveDialogStore.getState();
    dialogs.openOverview(target);
    const client = new QueryClient();
    const view = render(tree(client, true));
    harness.move = { ...moveIn("preparing", null), moveId: "another-move" };
    view.rerender(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      useTaskMoveDialogStore.getState().frozenTasks.has(target.taskId),
    ).toBe(true);

    act(() => dialogs.closeOverview(target));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(
      screen.getByRole("dialog", { name: "Moving “this task”" }),
    ).toBeTruthy();
  });

  it("lets Escape hide the undo screen, whose only footer action is Hide", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("rolling_back", null);
    render(tree(new QueryClient(), true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const dialog = screen.getByRole("dialog", { name: "Cancelling the move" });
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    expect(footer?.querySelectorAll("button")).toHaveLength(1);
    expect(footer?.textContent).toBe("Hide");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("task-move-hidden-bar").textContent).toContain(
      "Cancelling the move",
    );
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

  it("keeps focus through step changes and returns it to the title when Cancel disappears", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    const client = new QueryClient();
    const view = render(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Saving the latest work");
    const cancel = screen.getByRole("button", { name: "Cancel move" });
    cancel.focus();
    harness.move = baseMove({
      chats: [
        { chatId: "chat-1", sourceHostId: "host-laptop", state: "copying" },
      ],
    });
    view.rerender(tree(client, true));
    expect(document.activeElement).toBe(cancel);
    expect(
      screen.getByRole("listitem", { current: "step" }).textContent,
    ).toContain("Copy the chats");
    harness.move = baseMove({
      chats: [
        { chatId: "chat-1", sourceHostId: "host-laptop", state: "copied" },
      ],
    });
    view.rerender(tree(client, true));
    expect(
      screen.getByRole("listitem", { current: "step" }).textContent,
    ).toContain("Hand over to Acme");
    expect(document.activeElement).toBe(cancel);
    vi.useRealTimers();
    const pending = Promise.withResolvers<unknown>();
    harness.taskMove.mockReturnValue(pending.promise);
    const user = userEvent.setup();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(cancel.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement).toBe(cancel);
    await user.keyboard("{Enter}");
    expect(harness.taskMove).toHaveBeenCalledExactlyOnceWith({
      op: "cancel",
      body: { taskId: "task-1", moveId: MOVE_ID },
    });
    harness.move = { ...harness.move, state: "committed" };
    view.rerender(tree(client, true));
    expect(screen.queryByRole("button", { name: "Cancel move" })).toBeNull();
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Handing over to Acme");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
    await act(async () => {
      pending.resolve({
        kind: "move",
        move: harness.move,
        startsAllowed: false,
      });
      await pending.promise;
    });
  });

  it("announces step and offline changes without announcing saved counts", async () => {
    vi.useFakeTimers();
    const other = {
      chatId: "chat-2",
      sourceHostId: "host-laptop",
      state: "pending",
    } as const;
    harness.move = baseMove({
      chats: [...moveIn("preparing", null).chats, other],
    });
    const client = new QueryClient();
    const view = render(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("Saving the latest work");
    const count = screen.getByTestId("task-move-moved-count");
    expect(count.textContent).toBe("0 of 2 saved");
    expect(count.closest("[aria-live]")).toBeNull();
    harness.move = baseMove({
      chats: [
        { chatId: "chat-1", sourceHostId: "host-laptop", state: "published" },
        other,
      ],
    });
    view.rerender(tree(client, true));
    expect(count.textContent).toBe("1 of 2 saved");
    expect(status.textContent).toBe("Saving the latest work");
    harness.offlineHostIds = new Set(["host-laptop"]);
    view.rerender(tree(client, true));
    expect(status.textContent).toContain("Work MacBook Pro went offline");
    harness.offlineHostIds.clear();
    view.rerender(tree(client, true));
    expect(status.textContent).not.toContain("is back");
    harness.onlineHostIds = new Set(["host-laptop"]);
    view.rerender(tree(client, true));
    expect(status.textContent).toContain("Work MacBook Pro is back.");
    view.rerender(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    view.rerender(tree(client, true));
    expect(status.textContent).not.toContain("Work MacBook Pro is back.");
    harness.move = baseMove({
      chats: [{ ...other, state: "copying" }],
    });
    view.rerender(tree(client, true));
    expect(status.textContent).toBe("Copying the chats");
  });

  it("does not report a previous move’s computer returning in the next move", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    harness.offlineHostIds.add("host-laptop");
    const client = new QueryClient();
    const view = render(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole("status").textContent).toContain("went offline");
    harness.move = { ...harness.move, moveId: "another-move" };
    harness.offlineHostIds.clear();
    harness.onlineHostIds.add("host-laptop");
    view.rerender(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole("status").textContent).toBe(
      "Saving the latest work",
    );
  });

  it("stops an answer on the move's source computer even when the projected chat host differs", async () => {
    vi.useFakeTimers();
    harness.busyChatIds.add("chat-1");
    harness.stoppableChatIds.add("chat-1");
    harness.move = baseMove({
      chats: [
        {
          chatId: "chat-1",
          sourceHostId: "host-move-source",
          fromOwnerUserId: "user-me",
          state: "pending",
        },
      ],
    });
    const client = new QueryClient();
    const view = render(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole("dialog").textContent).toContain(
      "the answer so far is kept.",
    );
    vi.useRealTimers();
    const stop = screen.getByRole("button", { name: "Stop answer" });
    stop.focus();
    const pending = Promise.withResolvers<unknown>();
    harness.stop.mockReturnValue(pending.promise);
    const user = userEvent.setup();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(stop.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement).toBe(stop);
    await user.keyboard("{Enter}");
    expect(harness.stop).toHaveBeenCalledExactlyOnceWith({
      hostId: "host-move-source",
      epicId: "task-1",
      agentId: "chat-1",
      cascade: false,
    });
    harness.busyChatIds.clear();
    view.rerender(tree(client, true));
    expect(screen.queryByRole("button", { name: "Stop answer" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
    await act(async () => {
      pending.resolve(undefined);
      await pending.promise;
    });
  });

  it.each(["Cancel move", "Stop answer"])(
    "guards %s before redraw and across Hide and Show",
    async (name) => {
      const pending = Promise.withResolvers<unknown>();
      harness.taskMove.mockReturnValue(pending.promise);
      harness.stop.mockReturnValue(pending.promise);
      harness.busyChatIds.add("chat-1");
      harness.stoppableChatIds.add("chat-1");
      harness.move = moveIn("preparing", null);
      const client = new QueryClient();
      render(tree(client, true));
      const button = await screen.findByRole("button", { name });
      act(() => {
        button.click();
        button.click();
      });
      expect.soft(client.isMutating()).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "Hide" }));
      fireEvent.click(await screen.findByRole("button", { name: "Show" }));
      const reopened = await screen.findByRole("button", { name });
      expect(reopened.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(reopened);
      expect(client.isMutating()).toBe(1);
      pending.resolve({
        kind: "move",
        move: harness.move,
        startsAllowed: false,
      });
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(
        name === "Cancel move" ? harness.taskMove : harness.stop,
      ).toHaveBeenCalledTimes(1);
    },
  );

  it("does not stop an answer after its turn has ended", async () => {
    vi.useFakeTimers();
    harness.busyChatIds.add("chat-1");
    harness.stoppableChatIds.add("chat-1");
    harness.move = baseMove({
      chats: [
        {
          chatId: "chat-1",
          sourceHostId: "host-laptop",
          fromOwnerUserId: "user-me",
          state: "pending",
        },
      ],
    });
    render(tree(new QueryClient(), true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    const stop = screen.getByRole("button", { name: "Stop answer" });
    harness.justEndedChatIds.add("chat-1");
    fireEvent.click(stop);
    expect(harness.stop).not.toHaveBeenCalled();
  });

  it("shows the hidden bar only after Hide, hands focus to Show, and removes the bar on Show", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    const client = new QueryClient();
    const view = render(tree(client, true));
    screen.getByRole("button", { name: "Outside" }).focus();
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole("dialog")).toBeTruthy();
    const hide = screen.getByRole("button", { name: "Hide" });
    hide.focus();
    fireEvent.click(hide);
    const bar = screen.getByTestId("task-move-hidden-bar");
    expect(bar.textContent).toContain("Moving to Acme: saving the latest work");
    harness.offlineHostIds.add("host-laptop");
    view.rerender(tree(client, true));
    expect(bar.textContent).toContain(
      "saving the latest work · Work MacBook Pro went offline",
    );
    harness.move = baseMove({
      chats: [
        { chatId: "chat-1", sourceHostId: "host-laptop", state: "copying" },
      ],
    });
    view.rerender(tree(client, true));
    expect(bar.textContent).toContain("Moving to Acme: copying the chats");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.queryByTestId("task-move-hidden-bar")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Copying the chats");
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

  it("shows a successful result from the captured review and server target", async () => {
    captureStart();
    harness.move = matchedEndMove("done", "moved");
    const view = render(tree(new QueryClient(), true));
    await waitFor(() =>
      expect(
        useTaskMoveDialogStore.getState().results.get("task-1"),
      ).toMatchObject({
        line: "Moved to Acme",
        review: { moveId: MOVE_ID, taskId: "task-1", viewerId: "user-me" },
      }),
    );
    expect(screen.getByRole("heading", { name: /has moved/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    view.unmount();
  });

  it("reports a source computer only after this window saw it go offline", async () => {
    captureStart();
    harness.move = matchedEndMove("preparing", null);
    harness.onlineHostIds.add("host-laptop");
    const client = new QueryClient();
    const view = render(tree(client, true));
    harness.onlineHostIds.clear();
    harness.offlineHostIds.add("host-laptop");
    view.rerender(tree(client, true));
    harness.move = matchedEndMove("cancelled", "auto-cancelled");
    view.rerender(tree(client, true));
    await waitFor(() =>
      expect(
        useTaskMoveDialogStore.getState().results.get("task-1"),
      ).toMatchObject({
        line: "The move didn’t finish",
        offlineSource: "Work MacBook Pro",
      }),
    );
    expect(
      screen.getByRole("heading", { name: "The move didn’t finish" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Work MacBook Pro went offline").textContent,
    ).toContain("Work MacBook Pro went offline");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    view.unmount();
  });

  it("uses the server end target when the destination computer is offline", async () => {
    captureStart();
    harness.move = matchedEndMove("done", "moved");
    harness.offlineHostIds.add("host-box");
    render(tree(new QueryClient(), true));
    await screen.findByRole("dialog");
    expect(screen.getByRole("status").textContent).toContain(
      "Its bots arrive when build-box-01 is on.",
    );
    expect(
      screen.getByText(/read the bots’ chats until they arrive/).textContent,
    ).toContain("You can read the bots’ chats until they arrive.");
  });

  it("does not invent an offline cause after reload and keeps only the result line", async () => {
    captureStart();
    useTaskMoveDialogStore.setState(
      useTaskMoveDialogStore.getInitialState(),
      true,
    );
    harness.move = matchedEndMove("cancelled", "auto-cancelled");
    render(tree(new QueryClient(), true));
    await waitFor(() =>
      expect(
        useTaskMoveDialogStore.getState().results.get("task-1"),
      ).toMatchObject({
        line: "The move didn’t finish",
        review: null,
        offlineSource: null,
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("task-move-hidden-bar").textContent).toContain(
      "The move didn’t finish",
    );
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss move result" }),
    );
    expect(screen.queryByTestId("task-move-hidden-bar")).toBeNull();
    expect(rememberedMove("user-me", "task-1")).toBeNull();
  });

  it("does not open an ending in a window that did not start or observe the move", () => {
    useTaskMoveDialogStore.setState(
      useTaskMoveDialogStore.getInitialState(),
      true,
    );
    clearWindowMoves();
    harness.move = moveIn("done", "moved");
    render(tree(new QueryClient(), true));
    expect(useTaskMoveDialogStore.getState().results.has("task-1")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("task-move-hidden-bar")).toBeNull();
  });

  it("starts one fresh self-request when Try again is pressed twice", async () => {
    captureStart();
    harness.move = baseMove({
      from: { kind: "team", environmentId: "env-acme" },
      to: { kind: "personal", userId: "user-me" },
      state: "cancelled",
      endReason: "auto-cancelled",
      requestedByUserId: "user-me",
      chats: [
        { chatId: "c-api", state: "pending", sourceHostId: "host-laptop" },
      ],
    });
    const pending = Promise.withResolvers<unknown>();
    harness.taskMove.mockImplementation((call) =>
      call.op === "request"
        ? pending.promise
        : Promise.resolve({ kind: "move", move: null, startsAllowed: true }),
    );
    render(tree(new QueryClient(), true));
    const retry = await screen.findByRole("button", { name: "Try again" });
    act(() => {
      retry.click();
      retry.click();
    });
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "request"),
      ).toHaveLength(1),
    );
    expect(
      harness.taskMove.mock.calls.find(([call]) => call.op === "request")?.[0],
    ).toMatchObject({
      op: "request",
      body: { taskId: "task-1", recipientUserId: "user-me" },
    });

    const sent = harness.taskMove.mock.calls.find(
      ([call]) => call.op === "request",
    )?.[0];
    if (sent?.op !== "request") throw new Error("expected self request");
    expect(sent.body.moveId).not.toBe(MOVE_ID);
    pending.resolve({
      kind: "move",
      move: {
        ...harness.move,
        moveId: sent.body.moveId,
        state: "requested",
        endReason: null,
      },
      startsAllowed: false,
    });
    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().acceptTarget?.moveId).toBe(
        sent.body.moveId,
      ),
    );
  });

  it("opens a fresh destination review when Try again is allowed", async () => {
    captureStart();
    harness.move = matchedEndMove("cancelled", "auto-cancelled");
    render(tree(new QueryClient(), true));
    const retry = await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    expect(useTaskMoveDialogStore.getState().target).toMatchObject({
      taskId: "task-1",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    expect(useTaskMoveDialogStore.getState().results.has("task-1")).toBe(false);
  });

  it("does not offer retry to a recipient asked by another admin", async () => {
    captureStart();
    harness.move = baseMove({
      from: { kind: "team", environmentId: "env-acme" },
      to: { kind: "personal", userId: "user-me" },
      state: "cancelled",
      endReason: "auto-cancelled",
      requestedByUserId: "user-alex",
      chats: [
        { chatId: "c-api", state: "pending", sourceHostId: "host-laptop" },
      ],
    });
    render(tree(new QueryClient(), true));
    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByRole("dialog").querySelector('[data-slot="dialog-footer"]')
        ?.textContent,
    ).toContain("Close");
  });

  it("replaces an undismissed end with a second move and clears window state on sign-out", () => {
    captureStart();
    const review = useTaskMoveDialogStore.getState().reviews.get("task-1");
    if (review === undefined) throw new Error("expected captured review");
    useTaskMoveDialogStore.getState().finishMove("task-1", {
      viewerId: "user-me",
      moveId: MOVE_ID,
      line: "Moved to Acme",
      move: matchedEndMove("done", "moved"),
      waiting: false,
      review,
      offlineSource: null,
    });
    const secondMoveId = "move-2";
    useTaskMoveDialogStore.getState().captureStart({
      ...review,
      moveId: secondMoveId,
    });
    expect(useTaskMoveDialogStore.getState().results.has("task-1")).toBe(false);
    expect(
      useTaskMoveDialogStore.getState().reviews.get("task-1")?.moveId,
    ).toBe(secondMoveId);
    useTaskMoveDialogStore.getState().reset();
    expect(useTaskMoveDialogStore.getState().results.size).toBe(0);
    expect(useTaskMoveDialogStore.getState().reviews.size).toBe(0);
    expect(rememberedMove("user-me", "task-1")).toBeNull();
  });

  it("keeps a hidden result in the bar until Show and Done", async () => {
    captureStart();
    harness.move = matchedEndMove("done", "moved");
    useTaskMoveDialogStore.getState().setMoveHidden("task-1", MOVE_ID, true);
    const client = new QueryClient();
    const view = render(tree(client, true));
    await waitFor(() =>
      expect(screen.getByTestId("task-move-hidden-bar").textContent).toContain(
        "Moved to Acme",
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    view.unmount();
    render(tree(client, true));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).not.toHaveBeenCalled();
    expect(rememberedMove("user-me", "task-1")).toBeNull();
    expect(useTaskMoveDialogStore.getState().results.has("task-1")).toBe(false);
  });

  function checkEnd(
    endReason: TaskMove["endReason"],
    {
      local,
      hidden,
      reloaded,
      online,
    }: {
      readonly local: boolean;
      readonly hidden: boolean;
      readonly reloaded: boolean;
      readonly online: boolean;
    },
  ) {
    const result =
      local && (endReason === "moved" || endReason === "auto-cancelled");
    const dialog = result && !hidden && !reloaded;
    const scenario = JSON.stringify({ local, hidden, reloaded, online });
    expect(rememberedMove("user-me", "task-1"), scenario).toBe(
      result ? MOVE_ID : null,
    );
    expect(Boolean(screen.queryByRole("dialog")), scenario).toBe(dialog);
    expect(
      Boolean(screen.queryByTestId("task-move-hidden-bar")),
      scenario,
    ).toBe(result && !dialog);
    if (result && reloaded)
      expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    if (dialog && endReason === "moved")
      expect(screen.getByRole("status").textContent).toContain(
        online
          ? "1 bot moved to build-box-01"
          : "Its bots arrive when build-box-01 is on.",
      );
  }

  const flags = [false, true];
  const windows = flags.flatMap((local) =>
    flags.map((hidden) => ({ local, hidden })),
  );
  const sessions = flags.flatMap((reloaded) =>
    flags.map((online) => ({ reloaded, online })),
  );
  it.each([
    "moved",
    "cancelled",
    "declined",
    "expired",
    "auto-cancelled",
    "unknown",
  ] as const)(
    "shows %s only in the right window and surface across reload and presence changes",
    (endReason) => {
      for (const { local, hidden } of windows) {
        for (const { reloaded, online } of sessions) {
          useTaskMoveDialogStore.getState().reset();
          const client = new QueryClient();
          harness.move = matchedEndMove("preparing", null);
          if (local) captureStart();
          if (hidden)
            useTaskMoveDialogStore
              .getState()
              .setMoveHidden("task-1", MOVE_ID, true);
          if (reloaded)
            useTaskMoveDialogStore.setState(
              useTaskMoveDialogStore.getInitialState(),
              true,
            );
          const view = render(tree(client, true));
          harness.onlineHostIds = online ? new Set(["host-box"]) : new Set();
          harness.offlineHostIds = online ? new Set() : new Set(["host-box"]);
          harness.move = matchedEndMove(
            endReason === "moved" ? "done" : "cancelled",
            endReason,
          );
          view.rerender(tree(client, true));
          checkEnd(endReason, { local, hidden, reloaded, online });
          view.unmount();
          client.clear();
        }
      }
    },
  );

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

describe("retaining a task move result", () => {
  it.each(["Choose: Bot folders", "Open bot"])(
    "keeps the result dialog open after %s",
    (name) => {
      harness.onlineHostIds.add("host-box");
      captureStart();
      harness.move = matchedEndMove("done", "moved");
      render(tree(new QueryClient(), true));
      fireEvent.click(screen.getByRole("button", { name }));
      expect(screen.queryByRole("dialog")).toBeTruthy();
    },
  );
  it("drops a superseded marker on reload", () => {
    captureStart();
    useTaskMoveDialogStore.setState(
      useTaskMoveDialogStore.getInitialState(),
      true,
    );
    harness.move = {
      ...matchedEndMove("preparing", null),
      moveId: crypto.randomUUID(),
    };
    const client = new QueryClient();
    const view = render(tree(client, true));
    harness.move = { ...harness.move, state: "done", endReason: "moved" };
    view.rerender(tree(client, true));
    expect(rememberedMove("user-me", "task-1")).toBeNull();
  });
  it("drops duplicate tab markers on sign-out", () => {
    captureStart();
    const k = Object.keys(sessionStorage).find((k) =>
      k.includes("task-move-window-"),
    );
    if (!k) throw new Error("Expected a session marker");
    sessionStorage.setItem(
      k.replace(/window-[^:]+/, "window-otherlineage"),
      MOVE_ID,
    );
    useTaskMoveDialogStore.getState().reset();
    expect(
      Object.keys(sessionStorage).filter((k) =>
        k.includes("task-move-window-"),
      ),
    ).toEqual([]);
  });
  it("does not refreeze or replace the end on a stale preparing read", async () => {
    vi.useFakeTimers();
    captureStart();
    harness.move = matchedEndMove("done", "moved");
    const client = new QueryClient();
    const view = render(tree(client, true));
    expect(screen.queryByRole("button", { name: "Done" })).toBeTruthy();
    harness.move = matchedEndMove("preparing", null);
    view.rerender(tree(client, true));
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(useTaskMoveDialogStore.getState().frozenTasks.size).toBe(0);
  });
  it("does not say the bots are waiting again if the target goes offline after success", () => {
    captureStart();
    harness.move = matchedEndMove("done", "moved");
    harness.onlineHostIds.add("host-box");
    const client = new QueryClient();
    const view = render(tree(client, true));
    expect(screen.getByRole("status").textContent).toContain("1 bot moved");
    harness.onlineHostIds.clear();
    harness.offlineHostIds.add("host-box");
    view.rerender(tree(client, true));
    expect(screen.getByRole("status").textContent).toContain("1 bot moved");
  });
  it("reopens the hidden result after an empty read", () => {
    captureStart();
    harness.move = matchedEndMove("done", "moved");
    useTaskMoveDialogStore.getState().setMoveHidden("task-1", MOVE_ID, true);
    const client = new QueryClient();
    const view = render(tree(client, true));
    harness.move = null;
    view.rerender(tree(client, true));
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
  it("does not tell a recipient without retry access to try again", () => {
    captureStart();
    harness.move = {
      ...matchedEndMove("cancelled", "auto-cancelled"),
      from: { kind: "team", environmentId: "env-acme" },
      to: { kind: "personal", userId: "user-me" },
      requestedByUserId: "user-alex",
    };
    render(tree(new QueryClient(), true));
    expect(screen.getByRole("dialog").textContent).not.toContain("try again");
  });

  it("clears waiting when bots arrive while hidden, even if there is another outage", () => {
    captureStart();
    harness.move = matchedEndMove("done", "moved");
    useTaskMoveDialogStore.getState().setMoveHidden("task-1", MOVE_ID, true);
    harness.offlineHostIds.add("host-box");
    const client = new QueryClient();
    const view = render(tree(client, true));
    harness.offlineHostIds.clear();
    harness.onlineHostIds.add("host-box");
    view.rerender(tree(client, true));
    harness.onlineHostIds.clear();
    harness.offlineHostIds.add("host-box");
    view.rerender(tree(client, true));
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByRole("status").textContent).toContain("1 bot moved");
  });
  it("uses the resolved source team instead of a different captured team", () => {
    const facts = buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES);
    useTaskMoveDialogStore.getState().captureStart({
      viewerId: "user-me",
      taskId: "task-1",
      moveId: MOVE_ID,
      taskTitle: "Task",
      facts: {
        ...facts,
        now: {
          ...facts.now,
          owners: [
            {
              kind: "team",
              name: "Prior name",
              members: null,
              memberCount: null,
              sharedAsEditor: false,
            },
          ],
        },
      },
    });
    harness.move = {
      ...matchedEndMove("cancelled", "auto-cancelled"),
      from: { kind: "team", environmentId: "env-origin" },
      to: { kind: "personal", userId: "user-me" },
    };
    render(tree(new QueryClient(), true));
    expect(screen.getByRole("dialog").textContent).not.toContain("Prior name");
    expect(screen.getByRole("dialog").textContent).toContain("Origin team");
  });
});

it("waits for the first reliable target signal before offering folders", () => {
  captureStart();
  harness.move = matchedEndMove("done", "moved");
  const client = new QueryClient();
  const view = render(tree(client, true));
  expect(screen.getByRole("status").textContent).not.toContain("1 bot moved");
  expect(
    screen.queryByRole("button", { name: "Choose: Bot folders" }),
  ).toBeNull();
  harness.offlineHostIds.add("host-box");
  view.rerender(tree(client, true));
  expect(screen.getByRole("status").textContent).toContain("arrive when");
  harness.offlineHostIds.clear();
  harness.onlineHostIds.add("host-box");
  view.rerender(tree(client, true));
  expect(
    screen.queryByRole("button", { name: "Choose: Bot folders" }),
  ).toBeTruthy();
});
