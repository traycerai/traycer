import type { TaskMovePlan } from "@traycer/protocol/host/epic/task-move-cloud";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import type { MovePlaceLabel } from "@/lib/task-move/task-move-overview";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import type { MoveInputs } from "@/lib/task-move/task-move-facts";
import { INPUTS, MINI } from "@/lib/task-move/__tests__/task-move-fixtures";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  inputs: null as MoveInputs | null,
  source: { kind: "personal", name: "Personal" } as MovePlaceLabel | null,
  planHandle: null as string | null,
  refreshDestinationSetup: vi.fn(),
  sourceAdminNames: [] as string[],
  targetAdminNames: [] as string[],
  targetAdmin: false,
  targetEditor: false,
  sourceCanEdit: false,
  removedHostIds: new Set<string>(),
  localNotInPersonal: false,
  sharingReachable: true,
  recheckingSources: false,
  readsLoading: false,
  pathname: "/",
  search: "",
  navigate: vi.fn(),
  activate: vi.fn(),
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

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => harness.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string; readonly search: string };
    }) => unknown;
  }) =>
    options.select({
      location: { pathname: harness.pathname, search: harness.search },
    }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth }),
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: harness.activate,
}));
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string) => {
    harness.navigate(section);
    return true;
  },
  navigateToSettingsAnchor: (section: string, anchor: string) => {
    harness.navigate(section, anchor);
    return true;
  },
  closeSystemOverlay: vi.fn(),
}));
vi.mock("@/hooks/task-move/use-task-move-navigation", () => ({
  useTaskMoveNavigation: () => vi.fn(),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    useTaskPanelViewReachable: (view: string) =>
      view === "sharing" ? harness.sharingReachable : true,
  }),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: harness.inputs,
    source: harness.source,
    planHandle: harness.planHandle,
    loading: harness.readsLoading,
    recheckingSources: harness.recheckingSources,
    failed: false,
    outsideOwner: false,
    refreshDestinationSetup: harness.refreshDestinationSetup,
    sourceAdminNames: harness.sourceAdminNames,
    targetAdminNames: harness.targetAdminNames,
    targetAdmin: harness.targetAdmin,
    targetEditor: harness.targetEditor,
    sourceCanEdit: harness.sourceCanEdit,
    removedHostIds: harness.removedHostIds,
    localNotInPersonal: harness.localNotInPersonal,
  }),
}));

export const { TaskMoveDialogHost } = await import("../task-move-dialog");
export let queryClient: QueryClient;

export function reviewDialog() {
  return (
    <QueryClientProvider client={queryClient}>
      <TaskMoveDialogHost />
    </QueryClientProvider>
  );
}
export function openReview() {
  useTaskMoveDialogStore.getState().openOverview({
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme Platform",
  });
}

export function mount() {
  const view = render(reviewDialog());
  openReview();
  return view;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  harness.inputs = {
    ...INPUTS,
    sources: INPUTS.sources.filter((source) => source.state === "ok"),
  };
  harness.source = { kind: "personal", name: "Personal" };
  harness.planHandle = null;
  harness.refreshDestinationSetup.mockReset();
  harness.refreshDestinationSetup.mockResolvedValue(true);
  harness.sourceAdminNames = [];
  harness.targetAdminNames = [];
  harness.targetAdmin = false;
  harness.targetEditor = false;
  harness.sourceCanEdit = false;
  harness.removedHostIds.clear();
  harness.localNotInPersonal = false;
  harness.sharingReachable = true;
  harness.recheckingSources = false;
  harness.readsLoading = false;
  harness.pathname = "/";
  harness.search = "";
  useSettingsEnvironmentPickStore.getState().setPick(null);
  harness.navigate.mockReset();
  harness.activate.mockReset();
  useTaskMoveSetupStore.setState((state) => ({
    ...state,
    records: new Map(),
    dismissedKeys: new Set(),
  }));
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call) =>
    Promise.resolve(
      call.op === "preview"
        ? { kind: "preview", preview: harness.inputs?.preview ?? null }
        : { kind: "move", move: null, startsAllowed: true },
    ),
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useTaskMoveDialogStore.getState().reset();
  const setup = useTaskMoveSetupStore.getState();
  useTaskMoveSetupStore.setState({
    ...setup,
    records: new Map(),
    dismissedKeys: new Set(),
  });
});

export function outdatedTeamInputs(): MoveInputs {
  const current = harness.inputs;
  if (current === null) throw new Error("expected loaded move inputs");
  return {
    ...current,
    direction: "team-to-team",
    sourceEnvironmentId: "env-source",
    targetTeamId: "team-target",
    teamName: "Target Team",
    environmentId: "env-target",
    chats: current.chats.map((chat) =>
      chat.chatId === "c-pool"
        ? {
            ...chat,
            ownerUserId: "env-source",
            publishedAt: 1_735_516_800_000,
          }
        : chat,
    ),
    sources: INPUTS.sources.map((source) =>
      source.hostId === MINI ? { ...source, state: "outdated" } : source,
    ),
  };
}

export async function startMove(user: UserEvent): Promise<TaskMovePlan> {
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByTestId("task-move-start"));
  const [call] =
    harness.taskMove.mock.calls.find(([request]) => request.op === "start") ??
    [];
  if (call?.op !== "start") throw new Error("move did not start");
  return call.body.plan;
}

export { harness };
