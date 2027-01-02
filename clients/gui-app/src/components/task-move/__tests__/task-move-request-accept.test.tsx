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
  LARGE_MOVE,
  MOVE_ID,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { INITIAL_MOVE_CHOICES } from "@/lib/task-move/task-move-overview";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useSendTaskMoveRequest } from "@/hooks/task-move/use-task-move-calls";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  acceptDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import { TaskMoveSubmenu } from "../task-move-submenu";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  large: false,
  loading: false,
  personalAvailable: true,
  requesterId: "user-dana" as string | null,
  teamLabel: "Acme Platform",
  previewRefusals: [] as string[],
  noPersonalComputer: false,
  refreshDestinationSetup: vi.fn<() => Promise<boolean>>(),
  directoryFailed: false,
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
const auth = {
  ...signalSource("user-me").auth,
  taskMove: harness.taskMove,
  chosenSignIn: () => ({
    userId: "user-me",
    identityGeneration: 1,
    accountGeneration: 1,
    sessionFamily: "fixture-session",
  }),
};
vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: harness.toastError }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string; readonly search: string };
    }) => unknown;
  }) =>
    options.select({
      location: { pathname: "/epics/task-1/chat", search: "" },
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
    isError: false,
    retry: vi.fn(),
    members: [
      {
        userId: "user-dana",
        displayName: "Dana",
        email: "dana@acme.com",
        effectiveRole: "editor",
        inviteState: "accepted",
      },
      {
        userId: "user-me",
        displayName: "me@acme.com",
        email: "me@acme.com",
        effectiveRole: "admin",
        inviteState: "accepted",
      },
    ],
  }),
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: {
      ...INPUTS,
      direction: "team-to-person",
      sourceEnvironmentId: "env-acme",
      teamName: "Personal",
      chats: harness.large
        ? LARGE_MOVE.chats.map((chat) => ({
            ...chat,
            ownerUserId: chat.chatId === "c-pool" ? "user-dana" : "env-acme",
          }))
        : INPUTS.chats
            .filter((c) => !c.isPrivate && c.hostId === INPUTS.chats[0].hostId)
            .map((c) => ({ ...c, ownerUserId: "env-acme" })),
      environmentId: "env-personal",
      targets: harness.noPersonalComputer ? [] : INPUTS.targets,
      preview: null,
    },
    loading: harness.loading,
    recheckingSources: false,
    failed: false,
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
    expiresAt: null,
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
  harness.large = false;
  harness.loading = false;
  harness.personalAvailable = true;
  harness.requesterId = "user-dana";
  harness.teamLabel = "Acme Platform";
  harness.previewRefusals = [];
  harness.noPersonalComputer = false;
  harness.refreshDestinationSetup.mockReset().mockResolvedValue(true);
  harness.directoryFailed = false;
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
    if (call.op === "get")
      return Promise.resolve({
        kind: "move",
        move: request(),
        startsAllowed: true,
      });
    if (call.op === "preview")
      return Promise.resolve({
        kind: "preview",
        preview: { ...INPUTS.preview, refusals: harness.previewRefusals },
      });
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
  it.each([
    ["user-me", "Cancel"],
    ["user-dana", "Decline"],
  ])(
    "lets %s end a large request from the first question",
    async (id, label) => {
      const user = userEvent.setup();
      harness.large = true;
      harness.requesterId = id;
      mountAccept();
      await screen.findByText(/Only 1,000 chats/);
      await user.click(screen.getByRole("button", { name: label }));
      await waitFor(() => expect(calls("decline")).toHaveLength(1));
      expect(calls("start")).toHaveLength(0);
    },
  );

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

  it("shows display names and roles and sends a self-request straight to Personal review", async () => {
    harness.requesterId = "user-me";
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    useTaskMoveDialogStore.getState().openRequest({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    expect(await screen.findByRole("radio", { name: /You/ })).toBeTruthy();
    expect(
      screen.getByText(/all team chats in this task move with it/),
    ).toBeTruthy();
    expect(screen.getByText("Dana")).toBeTruthy();
    expect(screen.getByText("Editor")).toBeTruthy();
    expect(
      screen.getByText("Admin · Moves straight to your Personal review"),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("dana@acme.com");
    await user.click(screen.getByRole("radio", { name: /You/ }));
    await user.click(screen.getByTestId("task-move-send-request"));
    expect(
      await screen.findByRole("button", {
        name: "Move to Personal",
      }),
    ).toBeTruthy();
    expect(calls("request")).toHaveLength(1);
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

  it("closes and toasts when decline succeeds after polling already saw it cancelled", async () => {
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
    await screen.findByText("You declined the move. Nothing changed.");
    expect(harness.toast).not.toHaveBeenCalled();
    gate.resolve();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).toHaveBeenCalledWith(
      "You declined the move. Nothing changed.",
    );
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
      const key = acceptDraftKey({
        taskId: targetB.taskId,
        moveId: moveB.moveId,
      });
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
