import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  baseMove,
  INPUTS,
  MOVE_ID,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  loading: false,
  personalAvailable: true,
  declineGate: null as Promise<void> | null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string; readonly search: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/", search: "" } }),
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
        {
          environmentId: "env-acme",
          ownerKind: "organization",
          kind: "team",
          ownerId: "team-acme",
          effectiveRole: "admin",
          label: "Acme Platform",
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
      environmentId: "env-personal",
      preview: harness.loading ? null : INPUTS.preview,
    },
    loading: harness.loading,
    recheckingSources: false,
    failed: false,
    outsideOwner: false,
    refreshDestinationSetup: vi.fn(),
  }),
}));

const { TaskMoveDialogHost } = await import("../task-move-dialog");
function request(): TaskMove {
  return baseMove({
    from: { kind: "team", environmentId: "env-acme" },
    to: { kind: "personal", userId: "user-me" },
    targetHostId: null,
    state: "requested",
    requestedByUserId: "user-dana",
    expiresAt: null,
  });
}
function mountAccept(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskMoveDialogHost />
    </QueryClientProvider>,
  );
  useTaskMoveDialogStore.getState().openAccept({
    taskId: "task-1",
    moveId: MOVE_ID,
    taskTitle: "Checkout latency",
  });
}
function calls(op: TaskMoveCall["op"]): ReadonlyArray<TaskMoveCall> {
  return harness.taskMove.mock.calls
    .map(([call]) => call)
    .filter((call) => call.op === op);
}
beforeEach(() => {
  harness.loading = false;
  harness.personalAvailable = true;
  harness.declineGate = null;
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
      return Promise.resolve({ kind: "preview", preview: INPUTS.preview });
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
  useTaskMoveDialogStore.getState().reset();
});

describe("legacy task move requests", () => {
  it("allows only decline or dismissal for a pending personal transfer", async () => {
    mountAccept();
    expect(
      await screen.findByText(/Team tasks can only move to another team/),
    ).toBeTruthy();
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Computer" })).toBeNull();
  });

  it("declines an outstanding request without waiting for a computer", async () => {
    harness.loading = true;
    const user = userEvent.setup();
    mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    expect(decline).toHaveProperty("disabled", false);
    await user.click(decline);
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
  });

  it("locks Cancel and the dialog close control while decline is pending", async () => {
    let finish: () => void = () => undefined;
    harness.declineGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const user = userEvent.setup();
    mountAccept();
    await user.click(await screen.findByRole("button", { name: "Decline" }));
    expect(
      await screen.findByRole("button", { name: "Cancel" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
      "disabled",
      true,
    );
    finish();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull(),
    );
  });
});
