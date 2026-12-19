import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { INPUTS } from "@/lib/task-move/__tests__/task-move-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const REQUEST_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  toast: vi.fn(),
  toastError: vi.fn(),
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
vi.mock("@/hooks/environment/use-environment-members-list", () => ({
  useEnvironmentMembersList: () => ({
    isPending: false,
    members: [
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
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: { ...INPUTS, direction: "team-to-person", preview: null },
    loading: false,
  }),
}));

const { TaskMoveDialogHost } = await import("../task-move-dialog");

function request(): TaskMove {
  return {
    moveId: REQUEST_ID,
    from: { kind: "team", environmentId: "env-acme" },
    to: { kind: "personal", userId: "user-me" },
    targetHostId: null,
    state: "requested",
    endReason: null,
    chats: [],
    folders: [],
  };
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

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  answers = {
    get: { kind: "move", move: request() },
    preview: { kind: "preview", preview: INPUTS.preview },
    request: { kind: "move", move: request() },
    decline: { kind: "move", move: { ...request(), state: "cancelled" } },
    start: { kind: "move", move: { ...request(), state: "preparing" } },
  };
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call: TaskMoveCall) =>
    Promise.resolve(answers[call.op]),
  );
  harness.toast.mockReset();
  harness.toastError.mockReset();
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
        moveId: toSelf.body.moveId,
        taskTitle: "Checkout latency",
        atOverview: true,
      }),
    );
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
    await user.click(await screen.findByLabelText(/Copy it to build-box-01/));
    const move = screen.getByTestId("task-move-start");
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

  it("says a request that ended how it ended, with nothing to answer", async () => {
    answers.get = {
      kind: "move",
      move: { ...request(), state: "cancelled", endReason: "expired" },
    };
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
