import { TASK_MOVE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/task-move";
import { rememberedMove } from "@/stores/task-move/task-move-window";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import {
  baseMove,
  INPUTS,
  MOVE_ID,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { INITIAL_MOVE_CHOICES } from "@/lib/task-move/task-move-overview";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  useSendTaskMoveRequest,
  useTaskMoveQuery,
} from "@/hooks/task-move/use-task-move-calls";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import { TaskMoveSubmenu } from "../task-move-submenu";

const harness = vi.hoisted(() => ({
  pathname: "/epics/task-1/chat",
  navigate: vi.fn(),
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  generation: 1,
  loading: false,
  personalAvailable: true,
  current: undefined as TaskMove | null | undefined,
  refuse: false,
  requesterId: "user-dana" as string | null,
  teamLabel: "Acme Platform",
  previewRefusals: [] as string[],
  noPersonalComputer: false,
  refreshDestinationSetup: vi.fn<() => Promise<boolean>>(),
  directoryFailed: false,
  membersFailed: false,
  expiresAt: null as number | null,
  started: false,
  closed: false,
  checkAgain: vi.fn(),
  warning: "off",
  retry: vi.fn(),
  declineGate: null as Promise<void> | null,
  toastError: vi.fn<(message: string) => void>(),
  toast:
    vi.fn<
      (
        message: string,
        options: { action: { label: string; onClick: () => void } },
      ) => void
    >(),
}));
const signInSource = signalSource("user-me");
const auth = {
  ...signInSource.auth,
  taskMove: harness.taskMove,
  chosenSignIn: () => ({
    userId: "user-me",
    identityGeneration: harness.generation,
    accountGeneration: 1,
    sessionFamily: "fixture-session",
  }),
};
vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: harness.toastError }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => harness.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string; readonly search: string };
    }) => unknown;
  }) =>
    options.select({
      location: { pathname: harness.pathname, search: "" },
    }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth }),
  useHostClient: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
  useCloudChatList: () => ({ data: { chats: [] } }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isError: harness.directoryFailed,
    refetch: harness.retry,
    data: harness.directoryFailed
      ? undefined
      : {
          environments: [
            {
              environmentId: "env-acme",
              ownerKind: "organization",
              kind: "team",
              ownerId: "team-acme",
              effectiveRole: "admin",
              label: harness.teamLabel,
            },
            ...(harness.personalAvailable
              ? [
                  {
                    environmentId: "env-personal",
                    ownerKind: "user",
                    kind: "personal",
                    ownerId: "user-me",
                    effectiveRole: "owner",
                    label: "Personal",
                  },
                ]
              : []),
          ],
        },
  }),
}));
vi.mock("@/hooks/environment/use-environment-members-list", () => ({
  useEnvironmentMembersList: () => ({
    isPending: false,
    isError: harness.membersFailed,
    retry: harness.retry,
    members: [
      {
        userId: "user-private",
        displayName: "hidden@example.com",
        effectiveRole: "viewer",
        inviteState: "accepted",
      },
      {
        userId: "user-dana",
        displayName: "Dana Reed",
        email: "dana@acme.com",
        effectiveRole: "editor",
        inviteState: "accepted",
      },
      {
        userId: "user-me",
        displayName: "Taylor Finch",
        email: "me@acme.com",
        effectiveRole: "admin",
        inviteState: "accepted",
      },
    ],
  }),
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: (_target: object, mode: boolean | "request") => ({
    inputs: {
      ...INPUTS,
      direction: "team-to-person",
      sources:
        harness.warning === "missing"
          ? []
          : INPUTS.sources.map((c) => {
              if (c.state !== "off" && harness.warning === "partial")
                return { ...c, state: "error" };
              if (c.state === "off" && harness.warning === "unlisted")
                return {
                  ...c,
                  state: "unlisted",
                  label: "Sam Reed's computer",
                };
              return c;
            }),
      targets: harness.noPersonalComputer
        ? []
        : [
            ...INPUTS.targets,
            {
              ...INPUTS.targets[0],
              hostId: "host-second",
              label: "Travel notebook",
            },
          ],
      sourceEnvironmentId: "env-acme",
      teamName: "Personal",
      chats: INPUTS.chats
        .filter(
          (c) =>
            !c.isPrivate &&
            (mode === "request" || c.hostId === INPUTS.chats[0].hostId),
        )
        .map((c) => ({
          ...c,
          ownerUserId: "env-acme",
          publishedAt:
            harness.warning === "unsynced"
              ? null
              : new Date(2026, 11, 28, 14, 20).getTime(),
        })),
      environmentId: "env-personal",

      preview: null,
    },
    loading: harness.loading,
    source: { kind: "team", name: "Acme Platform" },
    recheckingSources: false,
    refreshSources: harness.checkAgain,
    failed: harness.warning === "missing",
    outsideOwner: false,
    refreshDestinationSetup: harness.refreshDestinationSetup,
  }),
}));

vi.mock("@/hooks/task-move/use-task-move-navigation", () => ({
  useTaskMoveNavigation: () => vi.fn(),
}));
const { TaskMoveDialogHost } = await import("../task-move-dialog");
let queryClient: QueryClient;
function request(): TaskMove {
  return baseMove({
    from: { kind: "team", environmentId: "env-acme" },
    to: { kind: "personal", userId: "user-me" },
    targetHostId: null,
    state: "requested",
    requestedByUserId: harness.requesterId,
    expiresAt: harness.expiresAt,
  });
}
function mountAccept() {
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <TaskMoveDialogHost />
    </QueryClientProvider>
  );
  const view = render(tree());
  useTaskMoveDialogStore.getState().openAccept({
    taskId: "task-1",
    moveId: MOVE_ID,
    taskTitle: "Checkout latency",
  });
  return () => view.rerender(tree());
}
function calls(op: TaskMoveCall["op"]): ReadonlyArray<TaskMoveCall> {
  return harness.taskMove.mock.calls
    .map(([call]) => call)
    .filter((call) => call.op === op);
}
beforeEach(() => {
  queryClient = new QueryClient();
  harness.generation = 1;
  harness.pathname = "/epics/task-1/chat";
  harness.navigate.mockReset();
  harness.loading = false;
  harness.personalAvailable = true;
  harness.requesterId = "user-dana";
  harness.teamLabel = "Acme Platform";
  harness.previewRefusals = [];
  harness.noPersonalComputer = false;
  harness.refreshDestinationSetup.mockReset().mockResolvedValue(true);
  harness.directoryFailed = false;
  harness.membersFailed = false;
  harness.expiresAt = null;
  harness.started = false;
  harness.closed = false;
  harness.current = undefined;
  harness.refuse = false;
  harness.warning = "off";
  harness.checkAgain.mockClear();
  harness.retry.mockClear();
  harness.declineGate = null;
  harness.toastError.mockReset();
  harness.toast.mockReset();
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "start" && harness.closed) {
      harness.current = {
        ...request(),
        state: "cancelled",
        endReason: "cancelled",
      };
      return Promise.resolve({
        kind: "move",
        move: harness.current,
        startsAllowed: true,
      });
    }
    if (call.op === "start") harness.started = true;
    if (harness.started)
      return Promise.resolve({
        kind: "move",
        move: { ...request(), state: "preparing", targetHostId: "host-second" },
        startsAllowed: true,
      });
    if (call.op === "get")
      return Promise.resolve({
        kind: "move",
        move: harness.current === undefined ? request() : harness.current,
        startsAllowed: true,
      });
    if (call.op === "preview")
      return Promise.resolve({
        kind: "preview",
        preview: { ...INPUTS.preview, refusals: harness.previewRefusals },
      });
    if (call.op === "cancel") harness.current = null;
    if (call.op === "request" && harness.refuse)
      return Promise.resolve({ kind: "refused", code: "TASK_LOCAL_ONLY" });
    if (call.op === "request") harness.current = request();
    if (call.op === "request")
      return Promise.resolve({
        kind: "move",
        move: request(),
        startsAllowed: true,
      });
    if (call.op === "decline" && harness.declineGate !== null)
      return harness.declineGate.then(() => ({
        kind: "move",
        move: { ...request(), state: "cancelled" },
        startsAllowed: true,
      }));
    return Promise.resolve({
      kind: "move",
      move: { ...request(), state: "cancelled" },
      startsAllowed: true,
    });
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  useTaskMoveSetupStore.setState({
    records: new Map(),
    dismissedKeys: new Set(),
  });
  useTaskMoveDialogStore.getState().reset();
});

describe("task move request acceptance", () => {
  it("cancels a move back to the viewer and says nothing was moved", async () => {
    const user = userEvent.setup();
    harness.requesterId = "user-me";
    mountAccept();
    expect(
      await screen.findByRole("button", { name: "Move to Personal" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Asked by/)).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith("Nothing was moved."),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts a move asked for from a tab's menu without leaving the screen", async () => {
    harness.pathname = "/epics/task-2/chat";
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({ kind: "preview", preview: INPUTS.preview });
      return Promise.resolve({
        kind: "move",
        move:
          call.op === "start"
            ? { ...request(), state: "preparing" }
            : request(),
        startsAllowed: true,
      });
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    act(() =>
      useTaskMoveDialogStore.getState().openAccept({
        taskId: "task-1",
        moveId: MOVE_ID,
        taskTitle: "Checkout latency",
        inBackground: true,
      }),
    );
    const accept = await screen.findByRole("button", {
      name: "Accept and move",
    });
    await waitFor(() => expect(accept).toHaveProperty("disabled", false));

    await user.click(accept);

    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledExactlyOnceWith(
        "Started moving “Checkout latency” to Personal.",
        expect.anything(),
      ),
    );
    expect(harness.navigate).not.toHaveBeenCalled();
  });

  it("shows the requesting team and Personal, with Decline in place of Cancel", async () => {
    mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    const header = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-header"]');
    expect(header?.textContent).toContain("Acme Platform");
    expect(header?.textContent).toContain("Personal");
    const footer = decline.closest('[data-slot="dialog-footer"]');
    if (!footer) throw new Error("Missing accept footer");
    expect(
      Array.from(
        footer.querySelectorAll("button"),
        (button) => button.textContent,
      ),
    ).toEqual(["Decline", "Accept and move"]);
  });

  it("accepts the original request on the computer chosen in review", async () => {
    const user = userEvent.setup();
    mountAccept();
    await user.click(await screen.findByRole("combobox", { name: "Computer" }));
    await user.click(screen.getByRole("option", { name: /Travel notebook/ }));
    const accept = screen.getByRole("button", { name: "Accept and move" });
    await waitFor(() => expect(accept).toHaveProperty("disabled", false));
    await user.click(accept);
    await waitFor(() => expect(calls("start")).toHaveLength(1));
    expect(calls("start")[0]).toMatchObject({
      body: {
        moveId: MOVE_ID,
        plan: { to: { kind: "personal" }, targetHostId: "host-second" },
      },
    });
    expect(useTaskMoveDialogStore.getState().started?.moveId).toBe(MOVE_ID);
  });

  it("does not hand off a cancelled answer as a successful start", async () => {
    harness.closed = true;
    mountAccept();
    const accept = await screen.findByRole("button", {
      name: "Accept and move",
    });
    await waitFor(() => expect(accept).toHaveProperty("disabled", false));
    await userEvent.click(accept);
    expect(calls("start")).toHaveLength(1);
    await screen.findByText("Acme Platform cancelled the request.");
    expect(harness.toast).not.toHaveBeenCalledWith(
      expect.stringContaining("press Move"),
    );
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
  });

  it("describes cancelling a Personal review in another window without a decline", async () => {
    harness.requesterId = "user-me";
    harness.current = {
      ...request(),
      state: "cancelled",
      endReason: "declined",
    };
    mountAccept();
    await screen.findByText("The move was cancelled.");
  });

  it("stops reading a closed review and names the task that stayed", async () => {
    harness.taskMove.mockResolvedValue({
      kind: "move",
      move: { ...request(), state: "cancelled", endReason: "expired" },
      startsAllowed: true,
    });
    vi.useFakeTimers();
    try {
      mountAccept();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(calls("get")).toHaveLength(1);
      expect(screen.getByRole("dialog").textContent).toContain(
        "The request expired. “Checkout latency” stays with Acme Platform.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers no answer for a past deadline even when still requested", async () => {
    harness.expiresAt = Date.now() - 1000;
    mountAccept();
    await screen.findByText("The deadline has passed.");
    expect(
      screen.queryByRole("button", { name: "Accept and move" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it("guards against a second or opposite answer in the same tick", async () => {
    mountAccept();
    const accept = await screen.findByRole("button", {
      name: "Accept and move",
    });
    await waitFor(() => expect(accept).toHaveProperty("disabled", false));
    const decline = screen.getByRole("button", { name: "Decline" });
    act(() => {
      decline.click();
      accept.click();
      decline.click();
    });
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    expect(calls("start")).toHaveLength(0);
  });

  it("opens the server move review after Personal's dropdown menu has unmounted", async () => {
    const requestAnswer = Promise.withResolvers<unknown>();
    harness.taskMove
      .mockResolvedValueOnce({
        kind: "move",
        move: null,
        startsAllowed: true,
      })
      .mockReturnValueOnce(requestAnswer.promise);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
        <DropdownMenu>
          <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <TaskMoveSubmenu
              taskId="task-1"
              title="Checkout latency"
              source={{ teamId: "team-acme", permissionRole: "editor" }}
              dropdown
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </QueryClientProvider>,
    );
    async function openMoveMenu() {
      await user.click(screen.getByText("Menu"));
      const moveMenu = await screen.findByRole("menuitem", {
        name: "Move to…",
      });
      await waitFor(() =>
        expect(moveMenu.getAttribute("aria-disabled")).not.toBe("true"),
      );
      await user.click(moveMenu);
      return screen.getByRole("menuitem", { name: "Personal" });
    }
    fireEvent.click(await openMoveMenu());

    await waitFor(() => expect(calls("request")).toHaveLength(1));
    expect(calls("request")[0]).toMatchObject({
      body: { taskId: "task-1", recipientUserId: "user-me" },
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    const personalItem = await openMoveMenu();
    expect(personalItem.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(personalItem).queryByTestId("task-move-personal-sending"),
    ).not.toBeNull();
    await user.keyboard("{Escape}{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();

    requestAnswer.resolve({
      kind: "move",
      move: request(),
      startsAllowed: true,
    });
    expect(
      await screen.findByRole("heading", {
        name: "Move “Checkout latency”",
      }),
    ).toBeTruthy();
    expect(useTaskMoveDialogStore.getState().acceptTarget).toMatchObject({
      taskId: "task-1",
      moveId: MOVE_ID,
    });
  });

  it("renders the merged take-over review with display names and no member email", async () => {
    mountAccept();
    expect(
      await screen.findByRole("heading", {
        name: "Move “Checkout latency”",
      }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("combobox", { name: "Computer" }),
    ).toBeTruthy();
    expect(screen.getByText(/Asked by Dana/)).toBeTruthy();
    const table = screen.getByRole("table");
    expect(table.textContent).toContain("Only you");
    expect(table.textContent).toContain("Priya Shah loses access");
    expect(table.textContent).toContain("The share link stops working");
    expect(
      screen.getByRole("button", { name: "Accept and move" }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("dana@acme.com");
    expect(document.body.textContent).not.toContain("me@acme.com");
  });

  function mountPicker() {
    if (harness.current === undefined) harness.current = null;
    render(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    useTaskMoveDialogStore.getState().openRequest(pickerTarget);
  }

  const pickerTarget = {
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme Platform",
  };
  function outgoing(): TaskMove {
    return {
      ...request(),
      requestedByUserId: "user-me",
      to: { kind: "personal", userId: "user-dana" },
      expiresAt: Date.now() + 86400000,
    };
  }

  async function enabled(name: string) {
    await screen.findByRole("button", { name });
    await waitFor(() =>
      expect(screen.getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    return screen.getByRole("button", { name });
  }

  function openRequestState(state: string) {
    if (state === "personal") harness.requesterId = "user-me";
    if (state === "unknown" || state === "personal" || state === "mine") {
      mountAccept();
      return;
    }
    if (state === "direct" || state === "waiting") harness.current = outgoing();
    if (state === "answered")
      harness.current = {
        ...outgoing(),
        state: "cancelled",
        endReason: "declined",
      };
    if (state === "direct") {
      render(
        <QueryClientProvider client={queryClient}>
          <TaskMoveDialogHost />
        </QueryClientProvider>,
      );
      useTaskMoveDialogStore.getState().openOverview(pickerTarget);
    } else mountPicker();
  }

  async function reopenReview(personal: boolean) {
    const label = personal ? "Move to Personal" : "Accept and move";
    await enabled(label);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const store = useTaskMoveDialogStore.getState();
    if (personal) store.openRequest(pickerTarget);
    else {
      const server = harness.taskMove.getMockImplementation();
      if (!server) throw new Error("Missing task move transport");
      harness.taskMove.mockImplementation((call) => {
        if (call.op !== "get") return server(call);
        harness.taskMove.mockImplementation(server);
        return Promise.resolve({ kind: "refused", code: "UNKNOWN" });
      });
      store.openAccept({ ...pickerTarget, moveId: MOVE_ID });
    }
    if (!personal)
      await waitFor(() =>
        expect(
          queryClient.getQueryState(taskMoveQueryKeys.move("user-me", "task-1"))
            ?.errorUpdateCount,
        ).toBeGreaterThan(0),
      );
    await enabled(label);
    expect(screen.queryByText("A request is waiting")).toBeNull();
    expect(calls("request")).toHaveLength(0);
    expect(calls("start")).toHaveLength(0);
    await userEvent.click(await enabled(personal ? "Cancel" : "Decline"));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
  }

  function observeTask(invitations: string) {
    return renderHook(
      (ids: string) =>
        useTaskMoveQuery("task-1", ids ? { invitations: ids } : "while-moving"),
      {
        initialProps: invitations,
        wrapper: ({ children }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
  }

  it("retries a notification without a cached answer or an open task", async () => {
    harness.taskMove.mockResolvedValueOnce({ kind: "unavailable" });
    mountAccept();
    await screen.findByText(
      "This request couldn't be read. Try again in a moment.",
    );
    await enabled("Accept and move");
    await enabled("Decline");
  });

  it("checks a native invitation before it arrives in the task list", async () => {
    const first = Promise.withResolvers<unknown>();
    const fresh = Promise.withResolvers<unknown>();
    harness.taskMove
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(fresh.promise);
    const task = observeTask("");
    expect(calls("get")).toHaveLength(1);
    mountAccept();
    await screen.findByRole("dialog");
    task.rerender(MOVE_ID);
    await act(async () => {
      first.resolve({ kind: "move", move: null, startsAllowed: true });
      await first.promise;
    });
    expect(calls("get")).toHaveLength(2);
    expect(
      screen.getByTestId("task-move-request-closed").textContent,
    ).toContain("Checking the request");
    fresh.resolve({ kind: "move", move: request(), startsAllowed: true });
    await enabled("Accept and move");
    await enabled("Decline");
  });

  it.each(
    ["empty", "declined"].flatMap(
      (previous) =>
        [
          [previous, "ok"],
          [previous, "unavailable"],
          [previous, "unknown"],
        ] as const,
    ),
  )("new invitation over %s / %s", async (previous, reply) => {
    queryClient.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
      kind: "move",
      startsAllowed: true,
      move:
        previous === "empty"
          ? null
          : {
              ...request(),
              moveId: "earlier",
              state: "cancelled",
              endReason: "declined",
            },
    });
    const server = harness.taskMove.getMockImplementation();
    if (!server) throw new Error("Missing task move transport");
    const gate = Promise.withResolvers<unknown>();
    harness.taskMove.mockImplementation((call) =>
      call.op === "get" ? gate.promise : server(call),
    );
    observeTask(MOVE_ID);
    await waitFor(() => expect(calls("get").length).toBeGreaterThan(0));
    mountAccept();
    expect(
      (await screen.findByTestId("task-move-request-closed")).textContent,
    ).toContain("Checking the request");
    harness.taskMove.mockImplementation(server);
    if (reply === "ok")
      gate.resolve({ kind: "move", move: request(), startsAllowed: true });
    else {
      gate.resolve(
        reply === "unknown"
          ? { kind: "refused", code: "UNKNOWN" }
          : { kind: "unavailable" },
      );
      await screen.findByText(
        "This request couldn't be read. Try again in a moment.",
      );
    }
    await enabled("Accept and move");
    await enabled("Decline");
    expect(calls("start")).toHaveLength(0);
    expect(calls("decline")).toHaveLength(0);
  });

  const actions = {
    "Move to Personal": "start",
    "Send request": "request",
    "Cancel request": "cancel",
    "Accept and move": "start",
    Decline: "decline",
    Cancel: "decline",
  } as const;
  type Action = keyof typeof actions;
  type Reply = "ok" | "lost" | "refused" | "notification" | "new sign-in";

  async function checkAfterPress(press: Action, outcome: Reply) {
    if (outcome === "new sign-in") {
      await act(() =>
        queryClient.invalidateQueries({
          queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
        }),
      );
      expect(useTaskMoveDialogStore.getState().attempts.size).toBe(0);
      expect(harness.toastError).not.toHaveBeenCalled();
      await enabled(press);
      if (press === "Decline" || press === "Accept and move") {
        await enabled("Accept and move");
        await userEvent.click(await enabled("Decline"));
        await waitFor(() =>
          expect(calls("decline")).toHaveLength(press === "Decline" ? 2 : 1),
        );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }
      return;
    }
    if (press === "Cancel request" && outcome === "ok") {
      harness.refuse = true;
      await userEvent.click(
        await screen.findByRole("radio", { name: /Dana Reed/ }),
      );
      await userEvent.click(await enabled("Send request"));
      await screen.findByText("The task isn’t in the cloud yet");
      await enabled("Check again");
      return;
    }
    if (outcome === "ok" || outcome === "notification") {
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      return;
    }
    if (
      outcome === "refused" &&
      (press === "Send request" || press === "Accept and move")
    ) {
      await screen.findByText("The task isn’t in the cloud yet");
      await userEvent.click(await enabled("Check again"));
    } else {
      const lost = {
        "Cancel request": "Couldn't cancel. Try again.",
        "Send request": "Couldn't send the request. Try again.",
        "Move to Personal": "Couldn't start the move. Try again.",
        "Accept and move": "Couldn't start the move. Try again.",
        Decline: "Couldn't decline. Try again.",
        Cancel: "Couldn't cancel the move",
      };
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        outcome === "lost" ? lost[press] : "This move can't be cancelled now.",
      );
    }
    await enabled(press);
  }

  async function interruptPress(
    outcome: Reply | "sign-in during check",
    preflight: boolean,
  ) {
    if (outcome === "notification") {
      observeTask("older");
      await waitFor(() =>
        expect(calls("get").length).toBeGreaterThanOrEqual(preflight ? 2 : 1),
      );
      if (preflight)
        harness.current = {
          ...outgoing(),
          state: "preparing",
          targetHostId: "host-second",
        };
    }
    if (outcome === "new sign-in" || outcome === "sign-in during check")
      act(() => {
        harness.generation++;
        signInSource.move("change");
      });
  }

  // Exercise only actions that are available in the given state. The next
  // press stays on the same mounted dialog to detect stale answers and locks.
  const replies = [
    "ok",
    "refused",
    "lost",
    "notification",
    "new sign-in",
  ] as const;
  const cases = replies.flatMap(
    (reply) =>
      [
        [reply === "lost" ? "answered" : "none", "Send request", reply],
        ["waiting", "Cancel request", reply],
        ["mine", "Accept and move", reply],
        ["mine", "Decline", reply],
        ["personal", "Cancel", reply],
      ] as const,
  );
  it.each([
    ...cases,
    ["direct", "Cancel request", "notification"],
    ["direct", "Cancel request", "ok"],
    ["personal", "Move to Personal", "ok"],
    ["waiting", "Cancel request", "sign-in during check"],
    ["personal", "close and reopen", "ok"],
    ["unknown", "close and reopen", "ok"],
  ] as const)("%s / %s / %s", async (state, press, outcome) => {
    openRequestState(state);
    if (press === "close and reopen") return reopenReview(state === "personal");
    if (press === "Send request")
      await userEvent.click(
        await screen.findByRole("radio", { name: /Dana Reed/ }),
      );
    const button = await enabled(press);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const server = harness.taskMove.getMockImplementation();
    if (!server) throw new Error("Missing task move transport");
    const gate = Promise.withResolvers<void>();
    const preflight =
      outcome === "sign-in during check" ||
      (outcome === "notification" && press === "Cancel request");
    const intercepted = preflight ? "get" : actions[press];
    harness.taskMove.mockClear().mockImplementation(async (call) => {
      if (call.op !== intercepted) return server(call);
      await gate.promise;
      if (outcome === "refused")
        return {
          kind: "refused",
          code:
            call.op === "cancel" || call.op === "decline"
              ? "CANCEL_NOT_ALLOWED"
              : "TASK_LOCAL_ONLY",
        };
      if (outcome === "lost" || outcome === "new sign-in")
        throw new Error("Lost reply");
      if (call.op === "request") {
        harness.current = { ...outgoing(), moveId: call.body.moveId };
        return { kind: "move", move: harness.current, startsAllowed: true };
      }
      if (call.op === "decline" || call.op === "cancel") {
        harness.current = {
          ...(harness.current ?? request()),
          moveId: call.body.moveId,
          state: "cancelled",
          endReason: call.op === "decline" ? "declined" : "cancelled",
        };
        return { kind: "move", move: harness.current, startsAllowed: true };
      }
      return server(call);
    });
    fireEvent.click(button);
    await waitFor(() => expect(harness.taskMove).toHaveBeenCalled());
    if (press === "Cancel request")
      expect(harness.taskMove.mock.calls[0][0].op).toBe("get");
    await waitFor(() => expect(calls(intercepted)).toHaveLength(1));
    await interruptPress(outcome, preflight);
    gate.resolve();
    await waitFor(() =>
      expect(queryClient.isMutating() + queryClient.isFetching()).toBe(0),
    );
    harness.taskMove.mockImplementation(server);
    expect(calls(actions[press])).toHaveLength(preflight ? 0 : 1);
    if (outcome === "sign-in during check") {
      await userEvent.click(await enabled(press));
      await waitFor(() => expect(calls("cancel")).toHaveLength(1));
      await screen.findByRole("radio", { name: /Dana Reed/ });
      return;
    }
    if (state === "direct" && outcome === "ok") {
      await screen.findByTestId("task-move-start");
      expect(screen.queryByRole("button", { name: press })).toBeNull();
      return;
    }
    if (preflight) {
      await screen.findByText("It’s already moving");
      expect(screen.queryByRole("button", { name: press })).toBeNull();
      return;
    }
    if (outcome === "lost" && press === "Accept and move") {
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
      try {
        await act(() =>
          queryClient.refetchQueries({
            queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
          }),
        );
      } finally {
        clock.mockRestore();
      }
    }
    await checkAfterPress(press, outcome);
  });

  it("retires a competing Send refusal when the winning request closes", async () => {
    const server = harness.taskMove.getMockImplementation();
    if (!server) throw new Error("Missing task move transport");
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "request") return server(call);
      harness.current = outgoing();
      return Promise.resolve({ kind: "refused", code: "TASK_MOVING" });
    });
    mountPicker();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Dana Reed/ }),
    );
    await userEvent.click(await enabled("Send request"));
    await screen.findByText("A request is waiting");
    harness.current = {
      ...outgoing(),
      state: "cancelled",
      endReason: "declined",
    };
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      }),
    );
    await enabled("Send request");
    expect(calls("request")).toHaveLength(1);
  });

  it("shows a waiting request before choosing and reopens the picker after cancelling", async () => {
    harness.current = outgoing();
    mountPicker();
    await screen.findByText("A request is waiting");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain(
      "Dana Reed has until",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Cancel request" }),
    );
    await screen.findByRole("radio", { name: /Dana Reed/ });
    expect(calls("cancel")).toHaveLength(1);
    expect(calls("request")).toHaveLength(0);
  });

  it("does not cancel an invitation answered while the picker blocker was visible", async () => {
    harness.current = {
      ...request(),
      requestedByUserId: "user-me",
      to: { kind: "personal", userId: "user-dana" },
    };
    mountPicker();
    const cancel = await screen.findByRole("button", {
      name: "Cancel request",
    });
    harness.current = {
      ...harness.current,
      state: "preparing",
      targetHostId: "host-second",
    };
    await userEvent.click(cancel);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Cancel request" }),
      ).toBeNull(),
    );
    expect(calls("cancel")).toHaveLength(0);
  });

  it("shows the server refusal inside the picker and lets the sender check again", async () => {
    harness.refuse = true;
    mountPicker();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Dana Reed/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Send request" }));
    await screen.findByText("The task isn’t in the cloud yet");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Open the task once",
    );
    expect(harness.toastError).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(
      await screen.findByRole("button", { name: "Send request" }),
    ).toHaveProperty("disabled", false);
    expect(calls("request")).toHaveLength(1);
  });

  it("leaves Send disabled until a current member is picked and never shows addresses", async () => {
    mountPicker();
    expect(
      await screen.findByRole("heading", { name: "Who takes the task?" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /Team member Viewer/ }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("@");
    expect(screen.queryByText("Owns and pays")).toBeNull();
    expect(screen.getByRole("button", { name: "Send request" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("offers a retry with no recipient or active Send after a failed member read", async () => {
    harness.membersFailed = true;
    mountPicker();
    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );
    expect(harness.retry).toHaveBeenCalledOnce();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByTestId("task-move-send-request")).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows the selected member's terms and warns the sender before sending", async () => {
    const user = userEvent.setup();
    mountPicker();
    await user.click(
      await screen.findByRole("radio", { name: /Dana Reed Editor/ }),
    );
    const summary = screen.getByText("Owns and pays").closest("dl");
    const day = new Date(Date.now() + 7 * 86400000).toLocaleDateString(
      "en-GB",
      { day: "numeric", month: "long" },
    );
    expect(summary?.textContent).toEqual(
      `Owns and paysDana ReedCan open itOnly DanaBots run onA computer Dana choosesTime to answerUntil ${day}. Work goes on meanwhile.`,
    );
    const send = screen.getByRole("button", {
      name: "Send request",
      description:
        /If Dana accepts, you and everyone else in Acme Platform lose access/,
    });
    await user.click(send);
    await waitFor(() =>
      expect(calls("request")[0]).toMatchObject({
        body: { recipientUserId: "user-dana" },
      }),
    );
  });

  it("names an offline computer and the saved copy risk with Send, without requiring consent", async () => {
    const user = userEvent.setup();
    mountPicker();
    await user.click(await screen.findByRole("radio", { name: /Dana Reed/ }));
    const send = screen.getByRole("button", {
      name: "Send request",
      description:
        /Mac mini is off.*Otherwise Dana can take Compare pool sizes as saved on 28 Dec 2026, 14:20. Its newer messages are lost for good/,
    });
    expect(screen.getByRole("dialog").textContent).toMatch(
      /If Dana accepts.*lose access.*Mac mini is off/,
    );
    expect(send).toHaveProperty("disabled", false);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(harness.checkAgain).toHaveBeenCalledOnce();
  });

  it("keeps the known offline loss with Send when another computer fails", async () => {
    harness.warning = "partial";
    mountPicker();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Dana Reed/ }),
    );
    const send = screen.getByRole("button", {
      name: "Send request",
      description: /Couldn't check.*Mac mini is off.*lost for good/,
    });
    expect(send).toHaveProperty("disabled", false);
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(harness.checkAgain).toHaveBeenCalledOnce();
  });

  it("keeps arrow navigation in the recipient list without sending a request", async () => {
    const user = userEvent.setup();
    mountPicker();
    const first = await screen.findByRole("radio", {
      name: /Team member Viewer/,
    });
    await user.click(first);
    const group = screen.getByRole("radiogroup", { name: "Member" });
    const self = within(group).getByRole("radio", {
      name: "You Admin · no request needed",
    });
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(self.getAttribute("aria-checked")).toBe("true"));
    expect(document.activeElement).toBe(self);
    expect(calls("request")).toHaveLength(0);
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(first.getAttribute("aria-checked")).toBe("true");
  });

  it.each([
    [
      "unlisted",
      "We couldn't check Sam Reed's computer.",
      /Sam Reed is off|Turn it on/,
    ],
    [
      "unsynced",
      "Compare pool sizes has to sync first.",
      /can take Compare pool sizes/,
    ],
    ["missing", "Couldn't check", /Mac mini is off/],
  ] as const)(
    "warns without blocking Send when the computer or copy is %s",
    async (kind, notice, wrong) => {
      harness.warning = kind;
      const user = userEvent.setup();
      mountPicker();
      await user.click(await screen.findByRole("radio", { name: /Dana Reed/ }));
      expect(document.body.textContent).toContain(notice);
      expect(document.body.textContent).not.toMatch(wrong);
      expect(
        screen.getByRole("button", { name: "Send request" }),
      ).toHaveProperty("disabled", false);
      await user.click(screen.getByRole("button", { name: "Check again" }));
      expect(harness.checkAgain).toHaveBeenCalledOnce();
    },
  );

  it("chooses You locally and opens Personal review only on Continue", async () => {
    harness.requesterId = "user-me";
    const user = userEvent.setup();
    mountPicker();
    await user.click(await screen.findByText("Admin · no request needed"));
    expect(calls("request")).toHaveLength(0);
    expect(screen.getByText("After the move")).toBeTruthy();
    expect(screen.getByText("Owns and pays").closest("dl")?.textContent).toBe(
      "Owns and paysYouCan open itOnly you",
    );
    expect(screen.queryByText("Send request")).toBeNull();
    expect(screen.queryByText("Check again")).toBeNull();
    await user.click(await enabled("Continue"));
    expect(
      await screen.findByRole("button", {
        name: "Move to Personal",
      }),
    ).toBeTruthy();
    expect(calls("request")).toMatchObject([
      { body: { recipientUserId: "user-me" } },
    ]);
    expect(calls("start")).toHaveLength(0);
  });

  it("keeps Decline enabled while Personal computers and preview are still loading", async () => {
    harness.loading = true;
    const user = userEvent.setup();
    mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    expect(decline).toHaveProperty("disabled", false);
    await user.click(decline);
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
  });

  it("lets the recipient retry a failed directory read or decline without accepting", async () => {
    harness.directoryFailed = true;
    const user = userEvent.setup();
    mountAccept();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(
      screen.getByRole("button", { name: "Accept and move" }),
    ).toHaveProperty("disabled", true);
    await user.click(retry);
    expect(harness.retry).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
  });

  it("keeps unresolved Personal distinct until its environment id arrives", async () => {
    harness.personalAvailable = false;
    harness.loading = true;
    mountAccept();
    expect(
      await screen.findByRole("button", { name: "Decline" }),
    ).toHaveProperty("disabled", false);
    expect(screen.queryByRole("combobox", { name: "Computer" })).toBeNull();
  });

  it("keeps Decline on the blocked accept screen when Personal has no computer", async () => {
    harness.noPersonalComputer = true;
    let finish: () => void = () => undefined;
    harness.declineGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const user = userEvent.setup();
    mountAccept();
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toMatch(/computer/i);
    const decline = screen.getByRole("button", { name: "Decline" });
    expect(decline).toHaveProperty("disabled", false);
    await user.click(decline);
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    expect(decline).toHaveProperty("disabled", true);
    finish();
    await waitFor(() =>
      expect(screen.queryByTestId("task-move-blocker")).toBeNull(),
    );
  });

  it("lets the requester cancel a blocked self-request and shows no decline or close footer", async () => {
    harness.requesterId = "user-me";
    harness.noPersonalComputer = true;
    const user = userEvent.setup();
    mountAccept();

    await screen.findByTestId("task-move-blocker");
    const footer = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-footer"]');
    expect(footer?.textContent).toContain("Cancel");
    expect(footer?.textContent).toContain("Check again");
    expect(footer?.textContent).not.toContain("Decline");
    expect(footer?.textContent).not.toContain("Close");
    if (!(footer instanceof HTMLElement)) throw new Error("Missing footer");
    const cancel = within(footer).getByRole("button", { name: "Cancel" });
    expect(cancel.dataset.variant).toBe("ghost");
    await user.click(cancel);
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    expect(harness.toast).toHaveBeenCalledWith("Nothing was moved.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps X as a close-only action for a blocked self-request", async () => {
    harness.requesterId = "user-me";
    harness.previewRefusals = ["FEATURE_OFF"];
    const user = userEvent.setup();
    mountAccept();

    await screen.findByTestId("task-move-blocker");
    expect(
      screen.getByRole("dialog").querySelector('[data-slot="dialog-footer"]')
        ?.textContent,
    ).toBe("Cancel");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("decline")).toHaveLength(0);
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("uses Cancel for a self-request review", async () => {
    harness.requesterId = "user-me";
    mountAccept();
    await screen.findByRole("button", { name: "Move to Personal" });
    expect(screen.getByRole("button", { name: "Cancel" }).dataset.variant).toBe(
      "ghost",
    );
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it.each([
    ["self-request", "user-me", "Couldn't cancel the move"],
    ["another person's request", "user-dana", "Couldn't decline. Try again."],
  ])(
    "shows the matching error when cancelling %s fails",
    async (_label, requesterId, expected) => {
      harness.requesterId = requesterId;
      const declineAnswer = Promise.withResolvers<void>();
      harness.declineGate = declineAnswer.promise;
      const user = userEvent.setup();
      mountAccept();
      const actionName = requesterId === "user-me" ? "Cancel" : "Decline";
      await user.click(await screen.findByRole("button", { name: actionName }));
      await waitFor(() => expect(calls("decline")).toHaveLength(1));
      declineAnswer.reject(new Error("transport unavailable"));
      await waitFor(() =>
        expect(harness.toastError).toHaveBeenCalledWith(expected),
      );
    },
  );

  it.each(["user-dana", null])(
    "keeps ghost Decline for a request from %s",
    async (requesterId) => {
      harness.requesterId = requesterId;
      mountAccept();
      const decline = await screen.findByRole("button", { name: "Decline" });
      expect(decline.dataset.variant).toBe("ghost");
    },
  );

  it.each(["env-acme", "team-acme", "dana@acme.com"] as const)(
    "does not show the source team identifier or email %s as its name",
    async (untrustedName) => {
      harness.teamLabel = untrustedName;
      harness.noPersonalComputer = true;
      mountAccept();
      await screen.findByTestId("task-move-blocker");
      expect(document.body.textContent).not.toContain(untrustedName);
      expect(document.body.textContent).toContain("the team");
    },
  );

  it.each([
    ["ADMIN_REQUIRED", "The person who asked can no longer move this task."],
    ["MOVE_ENDED", "This request is no longer open."],
    ["NOT_RECIPIENT", "You can’t answer this request."],
  ] as const)(
    "handles %s from the acceptance preview as a request status",
    async (code, line) => {
      harness.previewRefusals = [code];
      mountAccept();
      await waitFor(() =>
        expect(screen.getByRole("dialog").textContent).toContain(line),
      );
      expect(screen.queryByTestId("task-move-start")).toBeNull();
      await waitFor(() => expect(calls("preview").length).toBeGreaterThan(1));
    },
  );

  it("locks Decline and the dialog close control while decline is pending", async () => {
    let finish: () => void = () => undefined;
    harness.declineGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const user = userEvent.setup();
    mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    await user.click(decline);
    await waitFor(() => {
      expect(calls("decline")).toHaveLength(1);
      expect(decline).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        true,
      );
    });
    finish();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull(),
    );
  });

  it("closes without repeating the outcome when polling already saw the decline", async () => {
    const gate = Promise.withResolvers<void>();
    harness.declineGate = gate.promise;
    const user = userEvent.setup();
    mountAccept();
    await user.click(await screen.findByRole("button", { name: "Decline" }));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));

    harness.taskMove.mockResolvedValueOnce({
      kind: "move",
      move: { ...request(), state: "cancelled", endReason: "declined" },
      startsAllowed: true,
    });
    await queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
    });
    await screen.findByText(/You declined.*stays with Acme Platform/);
    expect(harness.toast).not.toHaveBeenCalled();
    gate.resolve();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("keeps focus while Personal resolves", async () => {
    harness.loading = true;
    harness.personalAvailable = false;
    const refresh = mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    decline.focus();
    harness.loading = false;
    harness.personalAvailable = true;
    refresh();
    await screen.findByRole("combobox", { name: "Computer" });
    expect(document.activeElement).toBe(decline);
  });

  it.each(["decline", "start"] as const)(
    "keeps task B's toast-opened review and draft when task A's %s settles late",
    async (action) => {
      const answerA = Promise.withResolvers<unknown>();
      const answerB = Promise.withResolvers<unknown>();
      const targetB = {
        taskId: "task-2",
        taskTitle: "Deploy staging",
        environmentId: "env-acme",
        teamName: "Acme Platform",
      };
      const moveB = { ...request(), moveId: "request-b" };
      harness.taskMove.mockImplementation((call) => {
        if (call.op === "request") return answerB.promise;
        if (call.op === action) return answerA.promise;
        if (call.op === "preview")
          return Promise.resolve({ kind: "preview", preview: INPUTS.preview });
        return Promise.resolve({
          kind: "move",
          move: call.body.taskId === targetB.taskId ? moveB : request(),
          startsAllowed: true,
        });
      });
      const sendB = renderHook(
        () => useSendTaskMoveRequest(targetB, targetB.taskTitle, null),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
      act(() => sendB.result.current.request("user-me"));
      await waitFor(() => expect(calls("request")).toHaveLength(1));
      sendB.unmount();

      const user = userEvent.setup();
      mountAccept();
      const button = await screen.findByRole("button", {
        name: action === "start" ? "Accept and move" : "Decline",
      });
      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      await user.click(button);
      await waitFor(() => expect(calls(action)).toHaveLength(1));

      answerB.resolve({ kind: "move", move: moveB, startsAllowed: false });
      await waitFor(() => expect(harness.toast).toHaveBeenCalledOnce());
      const [, options] = harness.toast.mock.calls[0];
      expect(options.action.label).toBe("Open request");
      act(() => options.action.onClick());
      const heading = await screen.findByRole("heading", {
        name: "Move “Deploy staging”",
      });
      expect(document.activeElement).toBe(heading);
      const key = moveDraftKey(targetB.taskId, "env-personal");
      const choices = { ...INITIAL_MOVE_CHOICES, targetHostId: "host-box" };
      act(() =>
        useTaskMoveDialogStore.getState().setDraftChoices(key, choices),
      );

      answerA.resolve({
        kind: "move",
        move: {
          ...request(),
          state: action === "start" ? "preparing" : "cancelled",
        },
        startsAllowed: true,
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      const state = useTaskMoveDialogStore.getState();
      expect(state.acceptTarget).toEqual({
        taskId: targetB.taskId,
        moveId: moveB.moveId,
        taskTitle: targetB.taskTitle,
      });
      expect(heading.isConnected).toBe(true);
      expect(document.activeElement).toBe(heading);
      expect(state.draftsByKey.get(key)).toEqual(choices);
      if (action === "start")
        expect(state.started).toMatchObject({
          taskId: "task-1",
          moveId: MOVE_ID,
        });
      if (action === "start")
        expect(state.reviews.get("task-1")).toMatchObject({
          viewerId: "user-me",
          taskId: "task-1",
          moveId: MOVE_ID,
          taskTitle: "Checkout latency",
          facts: { direction: "team-to-person" },
        });
    },
  );
});

it("clears a lost acceptance when a later read still shows the request", async () => {
  const pending = Promise.withResolvers<unknown>();
  let offline = false;
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "preview")
      return Promise.resolve({ kind: "preview", preview: INPUTS.preview });
    if (call.op === "start") return pending.promise;
    if (offline) return Promise.reject(new Error("offline"));
    return Promise.resolve({
      kind: "move",
      move: request(),
      startsAllowed: true,
    });
  });
  const user = userEvent.setup();
  mountAccept();
  const btn = await screen.findByRole("button", { name: "Accept and move" });
  await waitFor(() => expect(btn).toHaveProperty("disabled", false));
  await user.click(btn);
  offline = true;
  pending.reject(new Error("no network"));
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  offline = false;
  const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
  await act(async () => {
    await queryClient.refetchQueries({ queryKey });
  });
  expect(queryClient.getQueryData(queryKey)).toMatchObject({
    kind: "move",
    move: { state: "requested" },
  });
  expect(harness.toastError).not.toHaveBeenCalled();
  expect(rememberedMove("user-me", "task-1")).toBe(MOVE_ID);
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
  await act(async () => {
    await queryClient.refetchQueries({ queryKey });
  });
  clock.mockRestore();
  await waitFor(() =>
    expect(harness.toastError).toHaveBeenCalledWith(
      "Couldn't start the move. Try again.",
    ),
  );
  expect(harness.toastError).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(useTaskMoveDialogStore.getState().reviews.size).toBe(0);
  expect(rememberedMove("user-me", "task-1")).toBeNull();
});
