import { useTaskMoveQuery } from "@/hooks/task-move/use-task-move-calls";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import {
  baseMove,
  INPUTS,
  LARGE_MOVE,
  MINI,
  MOVE_ID,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  large: false,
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
      chats: harness.large
        ? LARGE_MOVE.chats.map((chat) => ({
            ...chat,
            hostId: MINI,
            publishedAt: new Date(2026, 11, 28, 14, 20).getTime(),
            ownerUserId: chat.chatId === "c-pool" ? "user-dana" : "env-acme",
          }))
        : INPUTS.chats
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
export const { TaskMoveDialogHost } = await import("../task-move-dialog");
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
  harness.large = false;
  harness.generation = 1;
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

export {
  observeTask,
  harness,
  signInSource,
  queryClient,
  request,
  mountAccept,
  calls,
  mountPicker,
  pickerTarget,
  outgoing,
  enabled,
};
