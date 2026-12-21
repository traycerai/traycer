import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  baseMove,
  INPUTS,
  LAPTOP,
  MOVE_ID as REQUEST_ID,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  toast: vi.fn(),
  toastError: vi.fn(),
}));

const router = vi.hoisted(() => ({
  navigate: vi.fn(),
  pathname: "/",
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => router.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => string;
  }) => options.select({ location: { pathname: router.pathname } }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: harness.toastError }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: { taskMove: harness.taskMove } }),
  useHostClient: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
  useCloudChatList: () => ({ data: { chats: [] } }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: {
      environments: [
        { environmentId: "env-me", kind: "personal", label: "Personal" },
        { environmentId: "env-acme", kind: "team", label: "Acme Platform" },
      ],
    },
  }),
}));
const memberRead = vi.hoisted(() => ({ failed: false, retry: vi.fn() }));
vi.mock("@/hooks/environment/use-environment-members-list", () => ({
  useEnvironmentMembersList: () => ({
    isPending: false,
    isError: memberRead.failed,
    retry: memberRead.retry,
    members: memberRead.failed
      ? []
      : [
          {
            userId: "user-dana",
            displayName: "Dana",
            email: "dana@acme.com",
            inviteState: "accepted",
          },
          {
            userId: "user-me",
            displayName: "Me",
            email: "me@acme.com",
            inviteState: "accepted",
          },
        ],
  }),
}));
// The person's own computers, and the team's task's chats on the team's.
const reads = vi.hoisted(() => ({ clonesUnread: false }));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: {
      ...INPUTS,
      direction: "team-to-person",
      preview: null,
      targets: reads.clonesUnread
        ? INPUTS.targets.map((target) => ({ ...target, clonePaths: null }))
        : INPUTS.targets,
    },
    loading: false,
  }),
}));

const { TaskMoveDialogHost } = await import("../task-move-dialog");

const EXPIRES_AT = Date.UTC(2031, 2, 14, 9, 30);

function request(): TaskMove {
  return baseMove({
    moveId: REQUEST_ID,
    from: { kind: "team", environmentId: "env-acme" },
    to: { kind: "personal", userId: "user-me" },
    targetHostId: null,
    state: "requested",
    requestedByUserId: "user-dana",
    expiresAt: EXPIRES_AT,
  });
}

function answered(move: TaskMove) {
  return { kind: "move", move, startsAllowed: true };
}

let answers: Partial<Record<TaskMoveCall["op"], unknown>>;

function sent(op: TaskMoveCall["op"]): ReadonlyArray<TaskMoveCall> {
  return harness.taskMove.mock.calls
    .map(([call]) => call)
    .filter((call) => call.op === op);
}

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskMoveDialogHost />
    </QueryClientProvider>,
  );
}

function openRequest(): void {
  mount();
  useTaskMoveDialogStore.getState().openAccept({
    taskId: "task-1",
    moveId: REQUEST_ID,
    taskTitle: "Checkout latency",
    atOverview: false,
  });
}

beforeEach(() => {
  reads.clonesUnread = false;
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  answers = {
    get: answered(request()),
    // A move to a person: the preview names the folder with no remote that
    // can never come.
    preview: {
      kind: "preview",
      preview:
        INPUTS.preview === null
          ? null
          : {
              ...INPUTS.preview,
              foldersNotBrought: [
                {
                  sourceHostId: LAPTOP,
                  folderPath: "/code/latency-notes",
                  reason: "no-remote-to-person",
                },
              ],
            },
    },
    request: answered(request()),
    decline: answered({ ...request(), state: "cancelled" }),
    start: answered({ ...request(), state: "preparing" }),
  };
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call: TaskMoveCall) =>
    Promise.resolve(answers[call.op]),
  );
  harness.toast.mockReset();
  harness.toastError.mockReset();
  memberRead.failed = false;
  memberRead.retry.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("a team's task moving to one of its members", () => {
  it("asks the picked member, and opens the request at once when the Admin picks themself", async () => {
    const user = userEvent.setup();
    mount();
    useTaskMoveDialogStore.getState().openRequest({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    answers.request = answered({
      ...request(),
      to: { kind: "personal", userId: "user-dana" },
    });
    await user.click(await screen.findByLabelText(/Dana/));
    await user.click(screen.getByTestId("task-move-send-request"));
    await waitFor(() => expect(sent("request")).toHaveLength(1));
    const toDana = sent("request").at(0);
    if (toDana?.op !== "request") throw new Error("no request");
    expect(toDana.body.taskId).toBe("task-1");
    expect(toDana.body.recipientUserId).toBe("user-dana");
    expect(toDana.body.moveId).toMatch(/^[0-9a-f-]{36}$/);
    expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();

    cleanup();
    answers.request = answered(request());
    mount();
    useTaskMoveDialogStore.getState().openRequest({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    await user.click(await screen.findByLabelText(/You/));
    await user.click(screen.getByTestId("task-move-send-request"));
    await waitFor(() => expect(sent("request")).toHaveLength(2));
    const toSelf = sent("request").at(1);
    if (toSelf?.op !== "request") throw new Error("no request");
    expect(toSelf.body.recipientUserId).toBe("user-me");
    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual({
        taskId: "task-1",
        moveId: REQUEST_ID,
        taskTitle: "Checkout latency",
        atOverview: true,
      }),
    );
  });

  it("closes only its own dialog when a late answer lands: one opened for another task since stays open", async () => {
    const user = userEvent.setup();
    mount();
    useTaskMoveDialogStore.getState().openRequest({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    let answer: (value: unknown) => void = () => undefined;
    harness.taskMove.mockImplementation((call: TaskMoveCall) =>
      call.op === "request"
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(answers[call.op]),
    );
    await user.click(await screen.findByLabelText(/Dana/));
    await user.click(screen.getByTestId("task-move-send-request"));
    await waitFor(() => expect(sent("request")).toHaveLength(1));
    useTaskMoveDialogStore.getState().closeRequest();
    useTaskMoveDialogStore.getState().openRequest({
      taskId: "task-2",
      taskTitle: "Another task",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    answer(
      answered({ ...request(), to: { kind: "personal", userId: "user-dana" } }),
    );
    await waitFor(() => expect(harness.toast).toHaveBeenCalled());
    expect(useTaskMoveDialogStore.getState().requestTarget?.taskId).toBe(
      "task-2",
    );
  });

  it("a changed recipient after a failed send goes out under a new move id, and a task that already has a request tells why", async () => {
    const user = userEvent.setup();
    mount();
    useTaskMoveDialogStore.getState().openRequest({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    harness.taskMove.mockRejectedValue(new Error("lost"));
    await user.click(await screen.findByLabelText(/Dana/));
    await user.click(screen.getByTestId("task-move-send-request"));
    await waitFor(() => expect(harness.toastError).toHaveBeenCalled());
    await user.click(screen.getByTestId("task-move-send-request"));
    await waitFor(() => expect(sent("request")).toHaveLength(2));
    await user.click(screen.getByLabelText(/You/));
    // The server already holds a request for this task.
    harness.taskMove.mockImplementation((call: TaskMoveCall) =>
      Promise.resolve(answers[call.op]),
    );
    harness.toastError.mockClear();
    answers.request = { kind: "refused", code: "TASK_MOVING" };
    await user.click(screen.getByTestId("task-move-send-request"));
    await waitFor(() => expect(sent("request")).toHaveLength(3));
    const [first, retry, other] = sent("request").map((call) =>
      call.op === "request" ? call.body : null,
    );
    expect(retry?.moveId).toBe(first?.moveId);
    expect(other?.recipientUserId).toBe("user-me");
    expect(other?.moveId).not.toBe(first?.moveId);
    await waitFor(() =>
      expect(harness.toastError).toHaveBeenCalledWith(
        expect.stringMatching(/already has a move or a request/),
      ),
    );
    expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
  });

  it("declines the request by its move id", async () => {
    const user = userEvent.setup();
    mount();
    useTaskMoveDialogStore.getState().openAccept({
      taskId: "task-1",
      moveId: REQUEST_ID,
      taskTitle: "Checkout latency",
      atOverview: false,
    });
    expect(
      await screen.findByText("Take over “Checkout latency”?"),
    ).toBeTruthy();
    await user.click(screen.getByTestId("task-move-decline"));
    await waitFor(() =>
      expect(sent("decline").at(0)?.body).toEqual({
        taskId: "task-1",
        moveId: REQUEST_ID,
      }),
    );
  });

  it("accepts by starting the request's own move to the person's Personal, from the overview", async () => {
    const user = userEvent.setup();
    mount();
    useTaskMoveDialogStore.getState().openAccept({
      taskId: "task-1",
      moveId: REQUEST_ID,
      taskTitle: "Checkout latency",
      atOverview: false,
    });
    await user.click(await screen.findByTestId("task-move-choose"));
    expect(
      await screen.findByText("Move “Checkout latency” to Personal"),
    ).toBeTruthy();
    // No question for the team computer that is off: its agent moves from
    // its last synced copy.
    expect(screen.queryByLabelText(/Leave it with me/)).toBeNull();
    // The preview says the folder with no remote stays: nothing to ask.
    expect(screen.queryByLabelText(/Copy to/)).toBeNull();
    const move = await screen.findByTestId("task-move-start");
    await waitFor(() => expect(move.hasAttribute("disabled")).toBe(false));
    await user.click(move);
    await waitFor(() => expect(sent("start")).toHaveLength(1));
    const start = sent("start").at(0);
    if (start?.op !== "start") throw new Error("no start");
    expect(start.body.moveId).toBe(REQUEST_ID);
    expect(start.body.plan.to).toEqual({ kind: "personal" });
    expect(start.body.plan.cloudCopyChatIds).toEqual(["c-pool"]);
    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().started?.moveId).toBe(
        REQUEST_ID,
      ),
    );
  });

  it("hands a start whose answer is lost to the moving view when the polled move shows it, instead of calling the request answered", async () => {
    vi.useFakeTimers();
    try {
      const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
      mount();
      useTaskMoveDialogStore.getState().openAccept({
        taskId: "task-1",
        moveId: REQUEST_ID,
        taskTitle: "Checkout latency",
        atOverview: true,
      });
      await act(() => vi.advanceTimersByTimeAsync(500));
      const move = screen.getByTestId("task-move-start");
      expect(move.hasAttribute("disabled")).toBe(false);
      harness.taskMove.mockImplementation((call: TaskMoveCall) => {
        if (call.op !== "start") return Promise.resolve(answers[call.op]);
        answers.get = answered({ ...request(), state: "preparing" });
        return new Promise(() => undefined);
      });
      fireEvent.click(move);
      await settle();
      expect(sent("start")).toHaveLength(1);
      // The next poll reads the move as started; the overview, which owns the
      // hand-off, is there to show the move.
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      const ops = harness.taskMove.mock.calls.map(([call]) => call.op);
      expect(ops.slice(ops.indexOf("start"))).toContain("get");
      expect(useTaskMoveDialogStore.getState().started?.moveId).toBe(
        REQUEST_ID,
      );
      expect(
        screen.queryByText("This request was already answered."),
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the request open when a later poll fails", async () => {
    vi.useFakeTimers();
    try {
      openRequest();
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(screen.getByTestId("task-move-accept")).toBeTruthy();
      answers.get = { kind: "unavailable" };
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(screen.getByTestId("task-move-accept")).toBeTruthy();
      expect(screen.queryByTestId("task-move-request-closed")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a failed member read with a retry, not an empty list", async () => {
    memberRead.failed = true;
    mount();
    useTaskMoveDialogStore.getState().openRequest({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    expect(await screen.findByTestId("task-move-members-failed")).toBeTruthy();
    expect(screen.queryByTestId("task-move-member")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(memberRead.retry).toHaveBeenCalledTimes(1);
  });

  it("hands a request its own accept already started to the moving view, not the 'already answered' line", async () => {
    answers.get = answered({ ...request(), state: "committed" });
    mount();
    useTaskMoveDialogStore.getState().openAccept({
      taskId: "task-1",
      moveId: REQUEST_ID,
      taskTitle: "Checkout latency",
      atOverview: false,
    });
    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().started?.moveId).toBe(
        REQUEST_ID,
      ),
    );
    expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
    expect(screen.queryByText("This request was already answered.")).toBeNull();
  });

  it("names the Admin who asked and when the request lapses", async () => {
    openRequest();
    expect(
      await screen.findByText(
        `Asked by Dana. Expires ${formatSettingsDate(EXPIRES_AT, true)}.`,
      ),
    ).toBeTruthy();
  });

  it.each([
    ["MOVE_ENDED", "This request is no longer open."],
    [
      "ADMIN_REQUIRED",
      "The person who asked can no longer move this task. Ask a team Admin to send it again.",
    ],
  ] as const)(
    "ends the accept on one line when the start is refused %s",
    async (code, line) => {
      answers.start = { kind: "refused", code };
      const user = userEvent.setup();
      openRequest();
      await user.click(await screen.findByTestId("task-move-choose"));
      const move = await screen.findByTestId("task-move-start");
      await waitFor(() => expect(move.hasAttribute("disabled")).toBe(false));
      await user.click(move);

      expect(await screen.findByText(line)).toBeTruthy();
      expect(screen.queryByTestId("task-move-start")).toBeNull();
      expect(screen.queryByTestId("task-move-choose")).toBeNull();
      expect(useTaskMoveDialogStore.getState().started).toBeNull();
    },
  );

  it("ends the request on one line when its decline is refused as sent to someone else", async () => {
    answers.decline = { kind: "refused", code: "NOT_RECIPIENT" };
    const user = userEvent.setup();
    openRequest();
    await user.click(await screen.findByTestId("task-move-decline"));

    expect(
      await screen.findByText(
        "You can’t answer this request. It was sent to someone else, or you are no longer in Acme Platform.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("task-move-decline")).toBeNull();
  });

  it("names the repos the person's computer must already have", async () => {
    reads.clonesUnread = true;
    if (INPUTS.preview === null) throw new Error("expected a preview");
    answers.preview = {
      kind: "preview",
      preview: {
        ...INPUTS.preview,
        reposNeededOnTarget: [
          { owner: "acme", repo: "checkout-api" },
          { owner: "acme", repo: "web" },
        ],
      },
    };
    const user = userEvent.setup();
    openRequest();
    await user.click(await screen.findByTestId("task-move-choose"));
    expect(
      await screen.findByText(
        "build-box-01 needs its own copy of acme/checkout-api and acme/web. Agents whose repository it lacks move without the code.",
      ),
    ).toBeTruthy();
  });

  it("says a request that ended how it ended, with nothing to answer", async () => {
    answers.get = answered({
      ...request(),
      state: "cancelled",
      endReason: "expired",
    });
    mount();
    useTaskMoveDialogStore.getState().openAccept({
      taskId: "task-1",
      moveId: REQUEST_ID,
      taskTitle: "Checkout latency",
      atOverview: false,
    });
    expect(
      await screen.findByText("The move request expired. Nothing changed."),
    ).toBeTruthy();
    expect(screen.queryByTestId("task-move-choose")).toBeNull();
  });
});
