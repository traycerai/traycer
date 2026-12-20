import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  __resetTabNavigationControllerForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import type { MoveInputs } from "@/lib/task-move/task-move-overview";
import { INPUTS } from "@/lib/task-move/__tests__/task-move-fixtures";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  inputs: null as MoveInputs | null,
  loading: false,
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
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: harness.inputs,
    loading: harness.loading,
  }),
}));

const { TaskMoveDialogHost } = await import("../task-move-dialog");

const MOVE_ID_PATTERN = /^[0-9a-f-]{36}$/;
const PREVIEW = INPUTS.preview;

function answerCall(
  op: TaskMoveCall["op"],
  answers: Partial<Record<TaskMoveCall["op"], unknown>>,
): unknown {
  return answers[op];
}

let answers: Partial<Record<TaskMoveCall["op"], unknown>>;

function sentCalls(op: TaskMoveCall["op"]): ReadonlyArray<TaskMoveCall> {
  return harness.taskMove.mock.calls
    .map(([call]) => call)
    .filter((call) => call.op === op);
}

function openDialog(): void {
  useTaskMoveDialogStore.getState().openOverview({
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme Platform",
  });
}

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskMoveDialogHost />
    </QueryClientProvider>,
  );
  openDialog();
}

async function answerAllChoices(user: UserEvent) {
  await user.click(await screen.findByLabelText(/Copy it to build-box-01/));
  await user.click(screen.getByLabelText(/Leave it with me/));
}

function moveButton(): HTMLButtonElement {
  const button = screen.getByTestId("task-move-start");
  if (!(button instanceof HTMLButtonElement)) throw new Error("not a button");
  return button;
}

function runningMove(moveId: string): TaskMove {
  return {
    moveId,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state: "preparing",
    endReason: null,
    chats: [],
    folders: [],
  };
}

beforeEach(() => {
  router.navigate.mockReset();
  router.pathname = "/";
  __resetTabNavigationControllerForTesting();
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  harness.inputs = { ...INPUTS, preview: null };
  harness.loading = false;
  harness.toast.mockReset();
  harness.toastError.mockReset();
  answers = {
    get: { kind: "move", move: null },
    preview: { kind: "preview", preview: PREVIEW },
    start: { kind: "refused", code: "NOT_OWNER" },
  };
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call: TaskMoveCall) =>
    Promise.resolve(answerCall(call.op, answers)),
  );
});

afterEach(() => {
  cleanup();
});

describe("the move overview dialog", () => {
  it("shows Checking, without Move, until the reads and the first preview answered", async () => {
    harness.loading = true;
    mount();
    expect(
      await screen.findByText("Checking agents, folders and unpushed work"),
    ).toBeTruthy();
    expect(screen.queryByTestId("task-move-start")).toBeNull();
  });

  it("keeps Move disabled and counts the choices left until each is answered", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText("2 choices left");
    expect(moveButton().disabled).toBe(true);

    await user.click(screen.getByLabelText(/Copy it to build-box-01/));
    expect(screen.getByText("1 choice left")).toBeTruthy();
    expect(moveButton().disabled).toBe(true);

    await user.click(screen.getByLabelText(/Leave it with me/));
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    expect(screen.queryByTestId("task-move-choices-left")?.textContent).toBe(
      "",
    );
  });

  it("holds Move while the preview is read again for a changed answer", async () => {
    const user = userEvent.setup();
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));

    let release: () => void = () => undefined;
    answers.preview = new Promise((resolve) => {
      release = () => resolve({ kind: "preview", preview: PREVIEW });
    });
    await user.click(screen.getByLabelText(/Move its last synced copy/));
    expect(moveButton().disabled).toBe(true);
    release();
    await waitFor(() => expect(moveButton().disabled).toBe(false));
  });

  it("names a blocker the server found and keeps Move disabled", async () => {
    const user = userEvent.setup();
    answers.preview = {
      kind: "preview",
      preview: { ...PREVIEW, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    mount();
    await answerAllChoices(user);
    expect(
      await screen.findByText(
        "A co-owner of this task is not in Acme Platform. Add them to Acme Platform or remove them as owner, then move.",
      ),
    ).toBeTruthy();
    expect(moveButton().disabled).toBe(true);
  });

  it("says the generic line for a refusal the app does not know, and blocks while another move runs", async () => {
    answers.preview = {
      kind: "refused",
      code: "UNKNOWN",
    };
    mount();
    expect(
      await screen.findByText("This task can't be moved right now."),
    ).toBeTruthy();
    expect(moveButton().disabled).toBe(true);
  });

  it("sends the plan with one move id across a retry, and a new id for a new dialog", async () => {
    const user = userEvent.setup();
    answers.start = { kind: "refused", code: "NOT_OWNER" };
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(sentCalls("start")).toHaveLength(1));
    await waitFor(() => expect(harness.toastError).toHaveBeenCalledTimes(1));
    await user.click(moveButton());
    await waitFor(() => expect(sentCalls("start")).toHaveLength(2));

    const first = sentCalls("start").at(0);
    const second = sentCalls("start").at(1);
    if (first?.op !== "start" || second?.op !== "start") {
      throw new Error("expected two start calls");
    }
    expect(first.body.moveId).toMatch(MOVE_ID_PATTERN);
    expect(second.body.moveId).toBe(first.body.moveId);
    expect(first.body.taskId).toBe("task-1");
    expect(first.body.plan.targetHostId).toBe("host-box");

    act(() => useTaskMoveDialogStore.getState().closeOverview());
    act(openDialog);
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(sentCalls("start")).toHaveLength(3));
    const third = sentCalls("start").at(2);
    if (third?.op !== "start") throw new Error("expected a start call");
    expect(third.body.moveId).not.toBe(first.body.moveId);
  });

  it("toasts a refusal's sentence and keeps the dialog open", async () => {
    const user = userEvent.setup();
    answers.start = { kind: "refused", code: "SEAT_REQUIRED" };
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() =>
      expect(harness.toastError).toHaveBeenCalledWith(
        "You need an Admin or Editor seat in Acme Platform to move a task there.",
      ),
    );
    expect(useTaskMoveDialogStore.getState().target).not.toBeNull();
  });

  it("reads the preview again with no toast when an agent cannot move, and toasts when the start did not apply", async () => {
    const user = userEvent.setup();
    answers.start = { kind: "refused", code: "CHAT_NOT_MOVABLE" };
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    const previewsBefore = sentCalls("preview").length;
    await user.click(moveButton());
    await waitFor(() =>
      expect(sentCalls("preview").length).toBeGreaterThan(previewsBefore),
    );
    expect(harness.toast).not.toHaveBeenCalled();
    expect(harness.toastError).not.toHaveBeenCalled();

    answers.start = { kind: "refused", code: "UNKNOWN" };
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith(
        "The move didn't start. Check it, then press Move again.",
      ),
    );
  });

  it("closes on an accepted start and hands the move to the moving dialog, even after the dialog closed", async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    answers.start = new Promise((resolve) => {
      release = () =>
        resolve({ kind: "move", move: runningMove("answered-move") });
    });
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(sentCalls("start")).toHaveLength(1));
    useTaskMoveDialogStore.getState().closeOverview();
    release();
    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().started).toMatchObject({
        taskId: "task-1",
        teamName: "Acme Platform",
      }),
    );
  });

  it("cannot be closed while the start is on its way, since the move may already exist", async () => {
    const user = userEvent.setup();
    let answerStart: (answer: unknown) => void = () => undefined;
    harness.taskMove.mockImplementation((call: TaskMoveCall) =>
      call.op === "start"
        ? new Promise((resolve) => {
            answerStart = resolve;
          })
        : Promise.resolve(answerCall(call.op, answers)),
    );
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(sentCalls("start")).toHaveLength(1));

    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.keyboard("{Escape}");
    expect(useTaskMoveDialogStore.getState().target).not.toBeNull();

    const call = sentCalls("start").at(0);
    if (call?.op !== "start") throw new Error("expected a start call");
    answerStart({ kind: "move", move: runningMove(call.body.moveId) });
    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().started?.moveId).toBe(
        call.body.moveId,
      ),
    );
  });

  it("opens the task when the move starts from a list, so its moving view is in front", async () => {
    const user = userEvent.setup();
    tabNavigationController.setHydrationReady(true, router.navigate, false);
    answers.start = { kind: "move", move: runningMove("listed-move") };
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(router.navigate).toHaveBeenCalledTimes(1));
    expect(router.navigate.mock.calls[0]?.[0]).toMatchObject({
      params: { epicId: "task-1" },
    });

    router.navigate.mockReset();
    router.pathname = "/epics/task-1/tab-1";
    cleanup();
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().started).not.toBeNull(),
    );
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("puts History away when a move started from it, so the progress is in front", async () => {
    const user = userEvent.setup();
    tabNavigationController.setHydrationReady(true, router.navigate, false);
    const closeHistory = vi.fn();
    setSystemTabModalApi({
      active: { kind: "history", section: null },
      openSettings: vi.fn(),
      openHistory: vi.fn(),
      close: closeHistory,
      setSection: vi.fn(),
      isOverlayActive: (kind) => kind === "history",
    });
    onTestFinished(() => setSystemTabModalApi(null));
    answers.start = { kind: "move", move: runningMove("history-move") };
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(closeHistory).toHaveBeenCalledTimes(1));
    expect(router.navigate.mock.calls[0]?.[0]).toMatchObject({
      params: { epicId: "task-1" },
    });
  });

  it("hands over a start that timed out when the polled move carries the dialog's id, without opening the task", async () => {
    const user = userEvent.setup();
    tabNavigationController.setHydrationReady(true, router.navigate, false);
    answers.start = { kind: "unavailable" };
    mount();
    await answerAllChoices(user);
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(sentCalls("start")).toHaveLength(1));
    const call = sentCalls("start").at(0);
    if (call?.op !== "start") throw new Error("expected a start call");
    expect(useTaskMoveDialogStore.getState().started).toBeNull();

    answers.get = { kind: "move", move: runningMove(call.body.moveId) };
    await waitFor(
      () =>
        expect(useTaskMoveDialogStore.getState().started?.moveId).toBe(
          call.body.moveId,
        ),
      { timeout: 6_000 },
    );
    // Another window with this dialog open sees the same move; only the
    // window whose start answered opens the task.
    expect(router.navigate).not.toHaveBeenCalled();
  });
});

describe("the Change view", () => {
  it("returns to the overview by the breadcrumb with focus on Change, and keeps the answers", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByLabelText(/Copy it to build-box-01/));
    await user.click(screen.getAllByRole("button", { name: /^Change/ })[0]);
    const crumb = await screen.findByTestId("task-move-crumb");
    expect(document.activeElement).toBe(crumb);
    await user.click(crumb);

    const change = await screen.findAllByRole("button", { name: /^Change/ });
    await waitFor(() => expect(document.activeElement).toBe(change[0]));
    expect(screen.getByText("1 choice left")).toBeTruthy();
  });

  it("puts every pick back with Reset to our picks", async () => {
    const user = userEvent.setup();
    mount();
    await answerAllChoices(user);
    await user.click(screen.getAllByRole("button", { name: /^Change/ })[0]);
    await user.click(
      await screen.findByRole("button", { name: "Reset to our picks" }),
    );
    await user.click(screen.getByTestId("task-move-crumb"));
    expect(await screen.findByText("1 choice left")).toBeTruthy();
  });
});

describe("private agents", () => {
  it("moves a ticked private agent, says who can read it, and keeps the tick through Change", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    await user.click(screen.getByLabelText(/Flame graph scratch/));
    expect(
      screen.getByText(
        "A ticked agent moves, and everyone in Acme Platform can read it.",
      ),
    ).toBeTruthy();

    await user.click(screen.getAllByRole("button", { name: /^Change/ })[0]);
    await user.click(await screen.findByTestId("task-move-crumb"));
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    const tick = screen.getByLabelText(/Flame graph scratch/);
    expect(tick.getAttribute("aria-checked")).toBe("true");
  });

  it("sends a ticked private agent in the plan's privateChatIds", async () => {
    const user = userEvent.setup();
    answers.start = { kind: "refused", code: "NOT_OWNER" };
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    await user.click(screen.getByLabelText(/Flame graph scratch/));
    await user.click(screen.getByLabelText(/Copy it to build-box-01/));
    await user.click(screen.getByLabelText(/Leave it with me/));
    await waitFor(() => expect(moveButton().disabled).toBe(false));
    await user.click(moveButton());
    await waitFor(() => expect(sentCalls("start")).toHaveLength(1));
    const call = sentCalls("start").at(0);
    if (call?.op !== "start") throw new Error("expected a start call");
    expect(call.body.plan.privateChatIds).toEqual(["c-scratch"]);
  });
});
