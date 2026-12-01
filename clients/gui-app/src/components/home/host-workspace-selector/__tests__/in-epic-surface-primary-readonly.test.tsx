import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type { OwnerTeardownSnapshot } from "@/lib/worktree/owner-teardown-snapshot";
import { teardownHolderKey } from "@/lib/worktree/owner-teardown-snapshot";
import type {
  WorktreeBinding,
  WorktreeBindingEntry,
  WorktreeFolderIntent,
  WorktreeIntent,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import { mergeWorktreeIntentsForDisplay } from "@/stores/chats/chat-session-store";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  SandboxCatalogue,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type {
  NewStagedSandboxTarget,
  SandboxStagingTask,
} from "@/components/composer/use-sandbox-staging";
import type { PreparedWorkspaceFolder } from "@traycer/protocol/host/epic/unary-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import { worktreeIntentStagingKey } from "@/lib/persist/keys";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { releaseRetiredAccountLocally } from "@/providers/account-preference-edge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { QUEUE_EDIT_FOLDERS_FIXED_NOTE } from "@/components/home/host-workspace-selector/workspace-run-item";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  openQueueEditStaging,
  queueEditStagingKey,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";

// ── Hook mocks: the real InEpicSurface pulls host/query/mutation hooks; every
// one is stubbed inert so the surface renders its REAL row-item mapping (the
// thing under test: bound rows must hand `canChangePrimary: false`). ──────────

const FAKE_CLIENT = {
  request: () => new Promise(() => undefined),
  getActiveHostId: () => "host-test",
  getRequestContextUserId: () => "user-test",
  onChange: () => () => undefined,
};
const mutationMocks = vi.hoisted(() => ({
  addBindingFolder: vi.fn(),
  createWorktree: vi.fn().mockResolvedValue({ perEntry: [] }),
  createPending: false,
  recordRecent: vi.fn(),
  removeBindingFolder: vi.fn().mockResolvedValue({}),
  setEntryMode: vi.fn(),
}));
const recentMocks = vi.hoisted(() => ({
  prepareRecent: vi.fn(),
  recordRecentAsync: vi.fn(),
}));
const teardownMocks = vi.hoisted(() => ({
  snapshot: vi.fn((_dropped: readonly string[]): OwnerTeardownSnapshot => ({
    holders: [],
    stopTargets: [],
  })),
}));
const teardownStopMocks = vi.hoisted(() => ({
  stopShell: vi.fn().mockResolvedValue({}),
  stopAgent: vi.fn().mockResolvedValue({ stoppedAgentIds: [] }),
}));
const listByPathsMocks = vi.hoisted(() => ({
  workspaces: [] as WorktreeWorkspaceSummaryV15[],
  isLoading: false,
}));
const folderActionsMocks = vi.hoisted(() => ({
  pickAndPrepareFolders: vi.fn(
    (): Promise<{ folders: PreparedWorkspaceFolder[] } | null> =>
      Promise.resolve(null),
  ),
}));
const toastMocks = vi.hoisted(() => ({
  reportableErrorToast: vi.fn(),
}));
/** What the chat chip's sandbox picker is handed; `null` is the suite's default. */
const chipMocks = vi.hoisted(() => ({
  hosts: null as HostScopeOption[] | null,
  task: null as SandboxStagingTask | null,
  user: null as AuthenticatedUser | null,
  catalogue: null as SandboxCatalogue | null,
  costs: null as UserSandboxCost | null,
}));

const RECENT_FOLDER: PreparedWorkspaceFolder = {
  workspacePath: "/repo/recent",
  workspaceName: "recent",
  repoIdentifier: null,
  repoUrl: null,
};

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => FAKE_CLIENT,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "host-test",
        label: "Test host",
        kind: "local",
        websocketUrl: null,
        version: null,
        transportDialability: "dialable",
      },
    ],
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePathsForClient: () => ({
    data: { workspaces: listByPathsMocks.workspaces },
    isFetching: listByPathsMocks.isLoading,
    isLoading: listByPathsMocks.isLoading,
  }),
}));
vi.mock("@/hooks/worktree/use-owner-teardown-snapshot", () => ({
  useOwnerTeardownSnapshot: () => teardownMocks.snapshot,
}));
vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/managed-command/use-managed-command-lifecycle-mutations")
    >()),
    useManagedCommandStop: () => ({
      mutateAsync: teardownStopMocks.stopShell,
      isPending: false,
    }),
  }),
);
vi.mock("@/hooks/agent/use-stop-agent-mutation", () => ({
  useAgentStop: () => ({
    mutateAsync: teardownStopMocks.stopAgent,
    isPending: false,
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-workspaces-refresh", () => ({
  useWorktreeWorkspacesRefresh: () => ({
    refresh: () => Promise.resolve(),
    isRefreshing: false,
    checkedAt: null,
    canRefresh: false,
    verifyFailed: false,
    refreshGeneration: 0,
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-set-entry-mode-mutation", () => ({
  useWorktreeSetEntryModeForClient: () => ({
    mutate: mutationMocks.setEntryMode,
    isPending: false,
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-import-mutation", () => ({
  useWorktreeImportForClient: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/worktree/use-worktree-create-mutation", () => ({
  useWorktreeCreateForClient: () => ({
    mutate: mutationMocks.createWorktree,
    mutateAsync: mutationMocks.createWorktree,
    isPending: mutationMocks.createPending,
  }),
}));
vi.mock(
  "@/hooks/workspace/use-workspace-binding-remove-entry-mutation",
  () => ({
    useWorkspaceBindingRemoveEntryForClient: () => ({
      mutate: mutationMocks.removeBindingFolder,
      mutateAsync: mutationMocks.removeBindingFolder,
      isPending: false,
    }),
    usePendingRemoveBindingEntryPaths: () => new Set<string>(),
  }),
);
vi.mock("@/hooks/workspace/use-workspace-binding-add-folder-mutation", () => ({
  useWorkspaceBindingAddFolderForClient: () => ({
    mutateAsync: mutationMocks.addBindingFolder,
    isPending: false,
  }),
}));
vi.mock(
  "@/hooks/workspace/use-workspace-record-recent-workspace-mutation",
  () => ({
    useWorkspaceRecordRecentWorkspace: () => ({
      mutate: mutationMocks.recordRecent,
      mutateAsync: recentMocks.recordRecentAsync,
    }),
  }),
);
vi.mock("@/hooks/workspace/use-workspace-list-recent-workspaces-query", () => ({
  useWorkspaceListRecentWorkspaces: () => ({
    data: {
      recentWorkspaces: [
        {
          path: RECENT_FOLDER.workspacePath,
          lastOpenedAt: "2026-08-20T00:00:00.000Z",
        },
      ],
    },
  }),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => ({ major: 1, minor: 2 }),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  // Host-parametric clone create: the panel now runs the
  // clone on the target host's own client via this hook, not the app-wide one.
  useEpicCreateChatForHostClient: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));
vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({
    folders: [],
    isLoading: false,
    isFetching: false,
  }),
}));
vi.mock("@/hooks/workspace/use-workspace-folder-actions", () => ({
  useWorkspaceFolderActionsForClient: () => ({
    pickAndPrepareFolders: folderActionsMocks.pickAndPrepareFolders,
    isPreparing: false,
  }),
  preparedWorkspaceFolderToWorkspaceFolderInfo: (value: unknown) => value,
}));
vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: () => [],
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({ data: undefined, isLoading: false }),
  useHostMutation: () => ({
    mutate: vi.fn(),
    mutateAsync: recentMocks.prepareRecent,
    isPending: false,
  }),
}));
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: chipMocks.hosts ?? [
          hostScopeOptionFixture({
            hostId: "host-test",
            name: "Test host",
          }),
        ],
        activeHostId: "host-test",
      }),
  };
});
vi.mock("@/hooks/auth/use-registered-hosts-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auth/use-registered-hosts-query")
  >()),
  useRegisteredHostsPollLiveness: () => undefined,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));
// The task's hosts come from the open epic's runtime, which this suite never
// mounts: the chip's staging is handed the task a test names.
vi.mock(
  "@/components/composer/use-sandbox-staging",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/composer/use-sandbox-staging")
    >()),
    useInTaskSandboxStagingSurface: (
      _epicId: string,
      surfaceKey: string,
      _namedHostId: string | null,
    ) => ({ surfaceKey, task: chipMocks.task }),
  }),
);
// Whether a pick asks to wake is this helper's assertion. The wake itself
// still runs, so a real pick elsewhere in the file keeps its effect.
vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>();
  return {
    ...actual,
    wakeSandboxOnPick: vi.fn(actual.wakeSandboxOnPick),
  };
});
vi.mock("@/hooks/auth/use-auth-user-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auth/use-auth-user-query")
  >()),
  useAuthUser: () => ({ data: chipMocks.user }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: chipMocks.catalogue }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: chipMocks.costs }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-defaults")
  >()),
  useSandboxDefaultsLookup: () => () => null,
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useMaybeEpicStore: (
    selector: (state: unknown) => unknown,
    _fallback: unknown,
  ) =>
    selector({
      chats: {
        byId: { "agent-1": { id: "agent-1", title: "Planner" } },
      },
      tuiAgents: { byId: {} },
    }),
}));
vi.mock("@/lib/epic-selectors", () => ({
  useChatById: () => null,
}));
vi.mock("@/components/home/worktree/worktree-scripts-dialog", () => ({
  // Open or not is all this suite reads of it.
  WorktreeScriptsDialog: (props: { readonly open: boolean }) =>
    props.open ? <div data-testid="scripts-dialog-open" /> : null,
}));
vi.mock("@/hooks/use-mutation-state-of", () => ({
  useIsMutatingOf: () => 0,
}));
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: (
    message: unknown,
    options: unknown,
    context: unknown,
  ): void => {
    toastMocks.reportableErrorToast(message, options, context);
  },
}));
// Always-open passthrough so Location menu items are queryable without
// fighting Radix pointer-open in jsdom (same mock as folder-controls).
vi.mock("@/components/ui/dropdown-menu", () => {
  const passthrough = (props: { readonly children: ReactNode }): ReactNode =>
    props.children;
  const item = (props: {
    readonly children: ReactNode;
    readonly onSelect?: () => void;
    readonly disabled?: boolean;
    readonly "data-testid"?: string;
  }): ReactNode => (
    <button
      type="button"
      data-testid={props["data-testid"]}
      disabled={props.disabled ?? false}
      onClick={props.onSelect}
    >
      {props.children}
    </button>
  );
  return {
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: (props: {
      readonly children: ReactNode;
      readonly "data-testid"?: string;
    }) => <div data-testid={props["data-testid"]}>{props.children}</div>,
    DropdownMenuItem: item,
    DropdownMenuLabel: (props: { readonly children: ReactNode }) => (
      <div>{props.children}</div>
    ),
    DropdownMenuSub: passthrough,
    DropdownMenuSubTrigger: item,
    DropdownMenuSubContent: (props: { readonly children: ReactNode }) => (
      <div>{props.children}</div>
    ),
    DropdownMenuPortal: passthrough,
  };
});

import { HostWorkspaceSelector } from "../host-workspace-selector";

function bindingEntry(input: {
  readonly workspacePath: string;
  readonly isPrimary: boolean;
}): WorktreeBindingEntry {
  return {
    workspacePath: input.workspacePath,
    mode: "local",
    repoIdentifier: null,
    worktreePath: null,
    branch: "main",
    isPrimary: input.isPrimary,
    isImported: false,
    setupState: "not_required",
    setupTerminalSessionId: null,
    setupExitCode: null,
    setupFailedAt: null,
    createdAt: 0,
    ownedSubmodules: [],
  };
}

const BINDING: WorktreeBinding = {
  entries: [
    bindingEntry({ workspacePath: "/repo/alpha", isPrimary: false }),
    bindingEntry({ workspacePath: "/repo/beta", isPrimary: true }),
  ],
};
let inFlightWorktreeIntent: WorktreeIntent | null = null;
let failedWorktreePaths: readonly string[] = [];
let queueEdit: {
  readonly queueItemId: string;
  readonly editSessionId: string;
  readonly carriesWorktreeIntent: boolean | null;
} | null = null;
const THREE_FOLDER_BINDING: WorktreeBinding = {
  entries: [
    bindingEntry({ workspacePath: "/repo/alpha", isPrimary: false }),
    bindingEntry({ workspacePath: "/repo/gamma", isPrimary: false }),
    bindingEntry({ workspacePath: "/repo/beta", isPrimary: true }),
  ],
};

function BoundSurfaceTree(props: {
  readonly kind: "chat" | "terminal-agent";
  readonly bindingResolved: boolean;
  readonly onBindingCommitted: ((paths: ReadonlyArray<string>) => void) | null;
  readonly binding: WorktreeBinding;
  readonly nonce: number;
}) {
  void props.nonce;
  return (
    <TooltipProvider>
      <HostWorkspaceSelector
        disabled={false}
        surface={{
          kind: props.kind,
          hostId: "host-test",
          epicId: "epic-1",
          tabId: "tab-1",
          ownerId: "owner-1",
          binding: props.binding,
          isOwnerActive: false,
          hasActiveTurn: false,
          ownerLabel: "Owner",
          inFlightWorktreeIntent,
          failedWorktreePaths,
          queueEdit,
          missingWorktreePaths: [],
          bindingResolved: props.bindingResolved,
          onBindingCommitted: props.onBindingCommitted,
          onForkOnHost: null,
          onForkOnNewSandbox: null,
        }}
      />
    </TooltipProvider>
  );
}

function renderBoundSurface(
  kind: "chat" | "terminal-agent",
  bindingResolved: boolean,
  onBindingCommitted: ((paths: ReadonlyArray<string>) => void) | null,
  binding: WorktreeBinding,
): { rerenderSurface: () => void } {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let nonce = 0;
  const tree = (nextNonce: number) => (
    <QueryClientProvider client={queryClient}>
      <BoundSurfaceTree
        kind={kind}
        bindingResolved={bindingResolved}
        onBindingCommitted={onBindingCommitted}
        binding={binding}
        nonce={nextNonce}
      />
    </QueryClientProvider>
  );
  const view = render(tree(nonce));
  return {
    rerenderSurface: () => {
      nonce += 1;
      view.rerender(tree(nonce));
    },
  };
}

beforeEach(() => {
  inFlightWorktreeIntent = null;
  failedWorktreePaths = [];
  queueEdit = null;
  recentMocks.prepareRecent.mockResolvedValue({ folders: [RECENT_FOLDER] });
  recentMocks.recordRecentAsync.mockResolvedValue({});
  mutationMocks.createWorktree.mockResolvedValue({ perEntry: [] });
  mutationMocks.removeBindingFolder.mockResolvedValue({});
  teardownStopMocks.stopShell.mockResolvedValue({});
  teardownStopMocks.stopAgent.mockResolvedValue({ stoppedAgentIds: [] });
  teardownMocks.snapshot.mockImplementation(() => ({
    holders: [],
    stopTargets: [],
  }));
});

afterEach(() => {
  cleanup();
  mutationMocks.addBindingFolder.mockReset();
  mutationMocks.createWorktree.mockReset();
  mutationMocks.recordRecent.mockReset();
  mutationMocks.removeBindingFolder.mockReset();
  mutationMocks.setEntryMode.mockReset();
  teardownStopMocks.stopShell.mockReset();
  teardownStopMocks.stopAgent.mockReset();
  teardownMocks.snapshot.mockReset();
  listByPathsMocks.workspaces = [];
  listByPathsMocks.isLoading = false;
  mutationMocks.createPending = false;
  folderActionsMocks.pickAndPrepareFolders.mockReset();
  folderActionsMocks.pickAndPrepareFolders.mockResolvedValue(null);
  toastMocks.reportableErrorToast.mockReset();
  recentMocks.prepareRecent.mockReset();
  recentMocks.recordRecentAsync.mockReset();
  useWorktreeIntentStagingStore.getState().resetForTests();
});

it("keeps a dispatched new-worktree branch visible while the binding is unchanged", async () => {
  seedResolvedBindingMetadata();
  inFlightWorktreeIntent = {
    entries: [newWorktreeIntent("/repo/alpha", "feat-replacement")],
  };

  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const alphaRow = (await screen.findAllByTestId("folder-row")).find(
    (row) => row.getAttribute("data-path") === "/repo/alpha",
  );

  expect(alphaRow).toBeDefined();
  if (alphaRow === undefined) return;
  expect(
    within(alphaRow).getByTestId("folder-branch-trigger").textContent,
  ).toContain("feat-replacement");
});

async function findAlphaRowOpen(): Promise<HTMLElement> {
  const alphaRow = (await screen.findAllByTestId("folder-row")).find(
    (row) => row.getAttribute("data-path") === "/repo/alpha",
  );
  if (alphaRow === undefined) throw new Error("alpha row not rendered");
  return alphaRow;
}

async function findAlphaRow(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const alphaRow = (await screen.findAllByTestId("folder-row")).find(
    (row) => row.getAttribute("data-path") === "/repo/alpha",
  );
  if (alphaRow === undefined) throw new Error("alpha row not rendered");
  return alphaRow;
}

describe("an idle chat's folder whose owed worktree failed", () => {
  beforeEach(() => {
    seedResolvedBindingMetadata();
    inFlightWorktreeIntent = {
      entries: [newWorktreeIntent("/repo/alpha", "polite-turtle")],
    };
  });

  it("reads Worktree · failed, and stages a Local pick instead of writing the binding", async () => {
    failedWorktreePaths = ["/repo/alpha"];
    renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();
    expect(
      within(alphaRow).getByTestId("folder-location-failed").textContent,
    ).toBe("Worktree · failed");

    fireEvent.click(within(alphaRow).getByTestId("folder-location-trigger"));
    fireEvent.click(within(alphaRow).getByTestId("folder-location-local"));

    expect(mutationMocks.setEntryMode).not.toHaveBeenCalled();
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(CHAT_STAGING_KEY)
      ]?.entries,
    ).toMatchObject([{ kind: "local", workspacePath: "/repo/alpha" }]);
  });

  it("reads an adopted worktree as that worktree, on its branch, once picked", async () => {
    failedWorktreePaths = ["/repo/alpha"];
    listByPathsMocks.workspaces = listByPathsMocks.workspaces.map(
      (workspace) =>
        workspace.workspacePath === "/repo/alpha"
          ? {
              ...workspace,
              worktrees: [
                ...workspace.worktrees,
                {
                  worktreePath: "/wt/adopted",
                  branch: "feat/adopted",
                  head: null,
                  isMain: false,
                  isLocked: false,
                },
              ],
            }
          : workspace,
    );
    renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();

    const user = userEvent.setup();
    await user.click(within(alphaRow).getByTestId("folder-location-trigger"));
    await user.click(within(alphaRow).getByTestId("folder-location-existing"));
    await user.click(
      await within(alphaRow).findByTestId("folder-location-import-/wt/adopted"),
    );

    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(CHAT_STAGING_KEY)
      ]?.entries,
    ).toMatchObject([
      {
        kind: "import",
        workspacePath: "/repo/alpha",
        worktreePath: "/wt/adopted",
      },
    ]);
    expect(mutationMocks.setEntryMode).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(
        within(alphaRow).queryByTestId("folder-location-failed"),
      ).toBeNull();
    });
    expect(
      within(alphaRow).getByTestId("folder-location-trigger").textContent,
    ).toContain("Existing worktree");
    expect(
      within(alphaRow).getByTestId("folder-branch-import-trigger").textContent,
    ).toContain("feat/adopted");

    await user.keyboard("{Escape}");
    await user.hover(screen.getByTestId("workspace-summary-trigger"));
    expect(
      (await screen.findByTestId("workspace-hover-draft-hint")).textContent,
    ).toBe("Switch to feat/adopted · applies on send");
  });

  it("still writes a Local pick straight to the binding when the folder is not failed", async () => {
    renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();
    expect(within(alphaRow).queryByTestId("folder-location-failed")).toBeNull();

    fireEvent.click(within(alphaRow).getByTestId("folder-location-trigger"));
    fireEvent.click(within(alphaRow).getByTestId("folder-location-local"));

    expect(mutationMocks.setEntryMode).toHaveBeenCalledTimes(1);
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(CHAT_STAGING_KEY)
      ],
    ).toBeUndefined();
  });
});

describe("an idle chat while a queued message is edited", () => {
  const EDIT_KEY = queueEditStagingKey("host-test", "epic-1", "owner-1", {
    queueItemId: "queue-item-1",
    sessionId: "edit-session-1",
  });

  beforeEach(() => {
    openQueueEditStaging(EDIT_KEY);
    seedResolvedBindingMetadata();
    // The chat still owes a worktree for alpha, so Local is a change.
    inFlightWorktreeIntent = {
      entries: [newWorktreeIntent("/repo/alpha", "polite-turtle")],
    };
  });

  it("stages a Local pick in the edit's own slot, not on the binding or the chat's slot", async () => {
    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: true,
    };
    renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();

    fireEvent.click(within(alphaRow).getByTestId("folder-location-trigger"));
    fireEvent.click(within(alphaRow).getByTestId("folder-location-local"));

    expect(mutationMocks.setEntryMode).not.toHaveBeenCalled();
    const staged = useWorktreeIntentStagingStore.getState().intentByKey;
    expect(staged[worktreeStagingKeyString(EDIT_KEY)]?.entries).toMatchObject([
      { kind: "local", workspacePath: "/repo/alpha" },
    ]);
    expect(staged[worktreeStagingKeyString(CHAT_STAGING_KEY)]).toBeUndefined();
  });

  it("remembers nothing for the folder from a pick made during the edit", async () => {
    const remember = vi.spyOn(
      useWorktreeIntentMemoryStore.getState(),
      "setFolderIntent",
    );
    onTestFinished(() => {
      remember.mockRestore();
    });
    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: true,
    };
    renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();

    fireEvent.click(within(alphaRow).getByTestId("folder-location-trigger"));
    fireEvent.click(within(alphaRow).getByTestId("folder-location-local"));

    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(EDIT_KEY)
      ],
    ).toBeDefined();
    expect(remember).not.toHaveBeenCalled();
  });

  it("keeps the binding fixed: Add is disabled and Remove is disabled, each with the reason", async () => {
    const user = userEvent.setup();
    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: true,
    };
    renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();

    const add = screen.getByTestId("folder-add");
    const remove = within(alphaRow).getByTestId("folder-remove");
    expect(add instanceof HTMLButtonElement && add.disabled).toBe(true);
    expect(remove instanceof HTMLButtonElement && remove.disabled).toBe(true);

    await user.hover(add.parentElement ?? add);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      QUEUE_EDIT_FOLDERS_FIXED_NOTE,
    );
    await user.unhover(add.parentElement ?? add);
    await user.hover(remove.parentElement ?? remove);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      QUEUE_EDIT_FOLDERS_FIXED_NOTE,
    );
  });

  it("disables a row's repository settings, with the reason, and enables them outside an edit", async () => {
    const user = userEvent.setup();
    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: true,
    };
    const view = renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();
    const trigger = within(alphaRow).getByTestId("folder-scripts-trigger");
    expect(trigger instanceof HTMLButtonElement && trigger.disabled).toBe(true);

    await user.hover(trigger.parentElement ?? trigger);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      QUEUE_EDIT_FOLDERS_FIXED_NOTE,
    );

    queueEdit = null;
    view.rerenderSurface();
    const enabled = within(await findAlphaRowOpen()).getByTestId(
      "folder-scripts-trigger",
    );
    expect(enabled instanceof HTMLButtonElement && enabled.disabled).toBe(
      false,
    );
  });

  it("closes a repository settings dialog opened before the edit began", async () => {
    const view = renderBoundSurface("chat", true, null, BINDING);
    const alphaRow = await findAlphaRow();
    fireEvent.click(within(alphaRow).getByTestId("folder-scripts-trigger"));
    expect(screen.getByTestId("scripts-dialog-open")).toBeTruthy();

    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: true,
    };
    view.rerenderSurface();

    expect(screen.queryByTestId("scripts-dialog-open")).toBeNull();
  });

  describe("a new worktree whose branch is not named yet, over a Local binding", () => {
    // The row's branch text tells the mode: a worktree row shows the intent's
    // own (still empty) name beside its source, a Local row shows the checkout's
    // branch.
    async function alphaBranchText(): Promise<string> {
      inFlightWorktreeIntent = {
        entries: [newWorktreeIntent("/repo/alpha", "")],
      };
      renderBoundSurface("chat", true, null, BINDING);
      const alphaRow = await findAlphaRow();
      return within(alphaRow).getByTestId("folder-branch-trigger").textContent;
    }

    it("reads as a worktree while a queued message is edited: the binding is not where it runs", async () => {
      queueEdit = {
        queueItemId: "queue-item-1",
        editSessionId: "edit-session-1",
        carriesWorktreeIntent: true,
      };

      expect(await alphaBranchText()).toBe("from main");
    });

    it("follows the binding's Local outside an edit", async () => {
      expect(await alphaBranchText()).toBe("mainfrom main");
    });
  });

  describe("a Locate under way", () => {
    const GAMMA: PreparedWorkspaceFolder = {
      workspacePath: "/repo/gamma",
      workspaceName: "gamma",
      repoIdentifier: { owner: "acme", repo: "app" },
      repoUrl: null,
    };
    const DELTA: PreparedWorkspaceFolder = {
      ...GAMMA,
      workspacePath: "/repo/delta",
      workspaceName: "delta",
    };

    /** Press Locate on the absent alpha row; the pick resolves when told to. */
    async function pressLocate(input: {
      readonly onBindingCommitted:
        | ((paths: ReadonlyArray<string>) => void)
        | null;
      readonly picked: ReadonlyArray<PreparedWorkspaceFolder>;
    }): Promise<{
      readonly view: { readonly rerenderSurface: () => void };
      readonly resolvePick: () => Promise<void>;
    }> {
      let resolveFolders: (value: {
        folders: PreparedWorkspaceFolder[];
      }) => void = () => undefined;
      folderActionsMocks.pickAndPrepareFolders.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFolders = resolve;
        }),
      );
      mutationMocks.addBindingFolder.mockResolvedValue({});
      listByPathsMocks.workspaces = [
        { ...resolvedSummary("/repo/alpha"), presence: "absent" },
        resolvedSummary("/repo/beta"),
      ];
      const view = renderBoundSurface(
        "chat",
        true,
        input.onBindingCommitted,
        BINDING,
      );
      fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
      fireEvent.click(await screen.findByTestId("folder-row-locate"));
      return {
        view,
        resolvePick: () =>
          act(async () => {
            resolveFolders({ folders: [...input.picked] });
            await Promise.resolve();
          }),
      };
    }

    it("replaces the absent folder when no edit begins meanwhile", async () => {
      const { resolvePick } = await pressLocate({
        onBindingCommitted: null,
        picked: [GAMMA],
      });

      await resolvePick();

      await waitFor(() => {
        expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith(
          expect.objectContaining({ workspacePath: "/repo/alpha" }),
        );
      });
      expect(mutationMocks.addBindingFolder).toHaveBeenCalledWith(
        expect.objectContaining({ workspacePath: "/repo/gamma" }),
      );
    });

    it("stops writing the binding once a queued message's edit begins mid-Locate, keeping what already landed", async () => {
      const onBindingCommitted = vi.fn();
      const { view, resolvePick } = await pressLocate({
        onBindingCommitted,
        picked: [GAMMA, DELTA],
      });
      let landGamma: (value: object) => void = () => undefined;
      mutationMocks.addBindingFolder.mockReturnValueOnce(
        new Promise((resolve) => {
          landGamma = resolve;
        }),
      );
      await resolvePick();
      await waitFor(() => {
        expect(mutationMocks.addBindingFolder).toHaveBeenCalledWith(
          expect.objectContaining({ workspacePath: "/repo/gamma" }),
        );
      });

      queueEdit = {
        queueItemId: "queue-item-1",
        editSessionId: "edit-session-1",
        carriesWorktreeIntent: true,
      };
      view.rerenderSurface();
      await act(async () => {
        landGamma({});
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(onBindingCommitted).toHaveBeenCalledWith(["/repo/gamma"]);
      });
      expect(mutationMocks.addBindingFolder).not.toHaveBeenCalledWith(
        expect.objectContaining({ workspacePath: "/repo/delta" }),
      );
      expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
    });
  });

  it("offers no Locate on a folder that is absent from the host", async () => {
    listByPathsMocks.workspaces = [
      { ...resolvedSummary("/repo/alpha"), presence: "absent" },
      resolvedSummary("/repo/beta"),
    ];
    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: true,
    };
    renderBoundSurface("chat", true, null, BINDING);
    fireEvent.click(screen.getByRole("button", { name: /^beta/ }));

    expect(await screen.findByTestId("folder-row-not-available")).toBeTruthy();
    expect(screen.queryByTestId("folder-row-locate")).toBeNull();
  });

  it("shows the note and no folder controls when the edit is read-only", async () => {
    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: false,
    };
    renderBoundSurface("chat", true, null, BINDING);

    fireEvent.click(screen.getByRole("button", { name: /^beta/ }));

    expect(
      (await screen.findByTestId("workspace-readonly-note")).textContent,
    ).toBe("Update this host to change a queued message's folders.");
    const triggers = screen.getAllByTestId("folder-location-trigger");
    for (const trigger of triggers) {
      expect(trigger.getAttribute("aria-disabled")).toBe("true");
    }
    fireEvent.click(triggers[0]);
    expect(screen.queryByTestId("folder-location-local")).toBeNull();
  });

  it("keeps the folders read-only without the note while the line is not yet known", async () => {
    queueEdit = {
      queueItemId: "queue-item-1",
      editSessionId: "edit-session-1",
      carriesWorktreeIntent: null,
    };
    renderBoundSurface("chat", true, null, BINDING);

    fireEvent.click(screen.getByRole("button", { name: /^beta/ }));

    const triggers = await screen.findAllByTestId("folder-location-trigger");
    for (const trigger of triggers) {
      expect(trigger.getAttribute("aria-disabled")).toBe("true");
    }
    expect(screen.queryByTestId("workspace-readonly-note")).toBeNull();
  });
});

it("merges a one-folder re-pick over a multi-folder dispatched intent", async () => {
  seedResolvedBindingMetadata();
  inFlightWorktreeIntent = {
    entries: [
      newWorktreeIntent("/repo/alpha", "feat-alpha-dispatched"),
      newWorktreeIntent("/repo/beta", "feat-beta-dispatched"),
    ],
  };
  useWorktreeIntentStagingStore.getState().stageIntent(CHAT_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-alpha-repicked")],
  });

  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const rows = await screen.findAllByTestId("folder-row");
  const branchFor = (workspacePath: string): string | null => {
    const row = rows.find(
      (candidate) => candidate.getAttribute("data-path") === workspacePath,
    );
    return row === undefined
      ? null
      : within(row).getByTestId("folder-branch-trigger").textContent;
  };

  expect(branchFor("/repo/alpha")).toContain("feat-alpha-repicked");
  expect(branchFor("/repo/beta")).toContain("feat-beta-dispatched");
});

it("lets a dispatched entry win its folder over the seed, keeping the seeded sibling", async () => {
  seedResolvedBindingMetadata();
  inFlightWorktreeIntent = mergeWorktreeIntentsForDisplay(
    {
      entries: [
        newWorktreeIntent("/repo/alpha", "polite-turtle"),
        newWorktreeIntent("/repo/beta", "polite-otter"),
      ],
    },
    { entries: [newWorktreeIntent("/repo/alpha", "feat-dispatched")] },
  );

  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const rows = await screen.findAllByTestId("folder-row");
  const branchFor = (workspacePath: string): string | null => {
    const row = rows.find(
      (candidate) => candidate.getAttribute("data-path") === workspacePath,
    );
    return row === undefined
      ? null
      : within(row).getByTestId("folder-branch-trigger").textContent;
  };

  expect(branchFor("/repo/alpha")).toContain("feat-dispatched");
  expect(branchFor("/repo/beta")).toContain("polite-otter");
});

describe.each(["chat", "terminal-agent"] as const)(
  "InEpicSurface (%s owner)",
  (kind) => {
    it("renders the primary pin read-only and offers NO Set-as-primary action on any bound row", async () => {
      renderBoundSurface(kind, true, null, BINDING);

      // Open the folder-rows popover from the collapsed summary.
      fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
      const rows = await screen.findAllByTestId("folder-row");
      expect(rows).toHaveLength(2);

      // The filled pin marks the bound primary (read-only display)...
      expect(screen.getByTestId("folder-primary-pin")).toBeTruthy();
      // ...and the collapsed chip agreed with it (isPrimary, not items[0]).
      expect(
        screen.getByRole("button", { name: /^beta/ }).textContent,
      ).toContain("beta");

      // No atomic set-primary RPC exists for a live binding - the action
      // must be absent on EVERY row of a bound surface.
      expect(screen.queryByTestId("folder-make-primary")).toBeNull();
      // The other row actions are still there (the rows are editable).
      expect(
        screen.getAllByRole("button", { name: /^(?:Move|Remove) / }).length,
      ).toBeGreaterThan(0);
    });
  },
);

it("explains why a terminal agent's host selector is locked", async () => {
  renderBoundSurface("terminal-agent", true, null, BINDING);

  const switcher = screen.getByRole("button", { name: "Host: Test host" });
  expect(switcher.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(switcher);
  expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
  await userEvent.setup().tab();
  expect((await screen.findByRole("tooltip")).textContent).toContain(
    "Terminal host is fixed",
  );
});

it("uses the shared host switcher for a live chat", () => {
  renderBoundSurface("chat", true, null, BINDING);

  const switcher = screen.getByRole("button", { name: "Host: Test host" });
  const switcherSlot = screen.getByTestId("host-workspace-selector-host-slot");
  expect(switcherSlot.className).toContain("flex-[0_1_auto]");
  expect(switcherSlot.className).toContain("max-w-[min(50%,50vw)]");
  expect(switcher.className).toContain("w-fit");
  expect(switcher.className).toContain("max-w-full");

  fireEvent.click(switcher);
  expect(screen.getByRole("option", { name: /Test host/ })).toBeTruthy();
  expect(screen.queryByTestId("composer-host-popover")).toBeNull();
});

it("shows Recent folders in a live chat picker but not a terminal-agent binding", async () => {
  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  expect(
    await screen.findByRole("button", { name: "Recent folders, 1" }),
  ).toBeTruthy();

  cleanup();
  renderBoundSurface("terminal-agent", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  expect(
    screen.queryByRole("button", { name: "Recent folders, 1" }),
  ).toBeNull();
});

it("keeps Recent unavailable until a chat binding snapshot resolves", () => {
  renderBoundSurface("chat", false, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));

  expect(
    screen.queryByRole("button", { name: "Recent folders, 1" }),
  ).toBeNull();
});

it("adds a Recent folder through the chat owner binding", async () => {
  mutationMocks.addBindingFolder.mockResolvedValue({});
  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Recent folders, 1" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add recent to context" }),
  );

  await waitFor(() => {
    expect(mutationMocks.addBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "chat",
      workspacePath: "/repo/recent",
    });
  });
});

it("drops the default from an in-epic folder summary held across retirement", async () => {
  const accountId = "user-1";
  const staging = useWorktreeIntentStagingStore;
  const binding = { entries: [...BINDING.entries] };
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: accountId,
      userName: "Alice",
      email: "alice@example.com",
    },
  });
  bindAccountPreferences({ accountId, legacyEmail: null });
  staging.persist.setOptions({ name: worktreeIntentStagingKey(accountId) });
  mutationMocks.addBindingFolder.mockResolvedValue({});
  const committed = vi.fn<(paths: ReadonlyArray<string>) => void>();
  try {
    const view = renderBoundSurface("chat", true, committed, binding);
    fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Recent folders, 1" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Add recent to context" }),
    );
    await waitFor(() =>
      expect(committed).toHaveBeenCalledWith([RECENT_FOLDER.workspacePath]),
    );

    act(() => {
      releaseRetiredAccountLocally({ accountId, legacyEmail: null });
      binding.entries.push(
        bindingEntry({
          workspacePath: RECENT_FOLDER.workspacePath,
          isPrimary: false,
        }),
      );
      const summary = resolvedSummary(RECENT_FOLDER.workspacePath);
      listByPathsMocks.workspaces = [
        {
          ...summary,
          worktrees: summary.worktrees.map((entry) => ({
            ...entry,
            head: "recent-head",
          })),
        },
      ];
      view.rerenderSurface();
    });
    expect(staging.getState().intentByKey).toEqual({});
    // The account is still signed in, so its record may exist; it holds no pick.
    expect(
      localStorage.getItem(worktreeIntentStagingKey(accountId)) ?? "",
    ).not.toContain(RECENT_FOLDER.workspacePath);
  } finally {
    bindAccountPreferences(null);
    useAuthStore.setState(useAuthStore.getInitialState());
    staging.persist.setOptions({ name: worktreeIntentStagingKey(null) });
    localStorage.removeItem(worktreeIntentStagingKey(accountId));
  }
});

it("removes a chat folder only after moving it to Recent succeeds", async () => {
  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(
    (
      await screen.findAllByRole("button", {
        name: /^(?:Move|Remove) alpha(?: to Recent)?$/,
      })
    )[0],
  );

  await waitFor(() => {
    expect(recentMocks.recordRecentAsync).toHaveBeenCalledWith({
      path: "/repo/alpha",
      bumpRecency: false,
      failureFeedback: "move_warning",
    });
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(1);
  });

  cleanup();
  recentMocks.recordRecentAsync.mockRejectedValueOnce(new Error("nope"));
  mutationMocks.removeBindingFolder.mockClear();
  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(
    (
      await screen.findAllByRole("button", {
        name: /^(?:Move|Remove) alpha(?: to Recent)?$/,
      })
    )[0],
  );

  await waitFor(() => {
    expect(recentMocks.recordRecentAsync).toHaveBeenCalledWith({
      path: "/repo/alpha",
      bumpRecency: false,
      failureFeedback: "move_warning",
    });
  });
  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
});

it("lets a chat remove its last folder and commits the folderless rebind", async () => {
  // The host writes the explicit folderless binding on the last removeEntry,
  // so the GUI must not hold the row hostage with a last-folder guard.
  renderBoundSurface("chat", true, null, {
    entries: [bindingEntry({ workspacePath: "/repo/alpha", isPrimary: true })],
  });
  fireEvent.click(screen.getByRole("button", { name: /^alpha/ }));
  const remove = (
    await screen.findAllByRole("button", {
      name: /^(?:Move|Remove) alpha(?: to Recent)?$/,
    })
  )[0];
  if (!(remove instanceof HTMLButtonElement)) {
    throw new TypeError("Expected a native remove button");
  }
  expect(remove.disabled).toBe(false);
  fireEvent.click(remove);

  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith(
      {
        epicId: "epic-1",
        ownerId: "owner-1",
        ownerKind: "chat",
        workspacePath: "/repo/alpha",
      },
      expect.anything(),
    );
  });
});

it("refuses terminal Update when metadata regresses to unresolved", async () => {
  const key = {
    surface: "owner" as const,
    hostId: "host-test",
    epicId: "epic-1",
    ownerKind: "terminal-agent" as const,
    ownerId: "owner-1",
  };
  useWorktreeIntentStagingStore.getState().stageIntent(key, {
    entries: [
      {
        kind: "worktree",
        scripts: null,
        workspacePath: "/repo/alpha",
        repoIdentifier: null,
        isPrimary: false,
        branch: {
          type: "new",
          name: "feat-unresolved",
          source: "main",
          carryUncommittedChanges: false,
        },
      },
    ],
  });

  renderBoundSurface("terminal-agent", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const update = await screen.findByRole("button", { name: "Update" });
  fireEvent.click(update);

  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(key)
    ],
  ).toBeDefined();
});

const TERMINAL_STAGING_KEY = {
  surface: "owner" as const,
  hostId: "host-test",
  epicId: "epic-1",
  ownerKind: "terminal-agent" as const,
  ownerId: "owner-1",
};
const CHAT_STAGING_KEY = {
  surface: "owner" as const,
  hostId: "host-test",
  epicId: "epic-1",
  ownerKind: "chat" as const,
  ownerId: "owner-1",
};

function shellHolder(
  label: string,
  ownerKind: WorktreeBusyHolder["ownerRef"]["ownerKind"],
): WorktreeBusyHolder {
  return {
    ownerRef: {
      epicId: "epic-1",
      ownerKind,
      ownerId: "owner-1",
    },
    holdKind: "supervised-shell",
    activity: "working",
    label,
  };
}

function chatTurnHolder(label: string): WorktreeBusyHolder {
  return {
    ownerRef: {
      epicId: "epic-1",
      ownerKind: "chat",
      ownerId: "owner-1",
    },
    holdKind: "chat-turn",
    activity: "working",
    label,
  };
}

function shellSnapshot(
  label: string,
  commandId: string,
  ownerKind: WorktreeBusyHolder["ownerRef"]["ownerKind"],
): OwnerTeardownSnapshot {
  const holder = shellHolder(label, ownerKind);
  return {
    holders: [{ ...holder, holderKey: teardownHolderKey(holder, undefined) }],
    stopTargets: [
      {
        kind: "supervised-shell",
        commandId,
        holderKey: teardownHolderKey(holder, undefined),
      },
    ],
  };
}

function newWorktreeIntent(
  workspacePath: string,
  branchName: string,
): WorktreeFolderIntent {
  return {
    kind: "worktree",
    scripts: null,
    workspacePath,
    repoIdentifier: null,
    isPrimary: false,
    branch: {
      type: "new",
      name: branchName,
      source: "main",
      carryUncommittedChanges: false,
    },
  };
}

function resolvedSummary(workspacePath: string): WorktreeWorkspaceSummaryV15 {
  return {
    workspacePath,
    isGitRepo: true,
    repoIdentifier: { owner: "acme", repo: "app" },
    mainBranch: "main",
    worktrees: [
      {
        worktreePath: workspacePath,
        branch: "main",
        head: null,
        isMain: true,
        isLocked: false,
      },
    ],
    scripts: null,
    repoBranchPrefix: { status: "absent" },
    resolvedAt: 1,
    presence: "present",
  };
}

function seedResolvedBindingMetadata(): void {
  listByPathsMocks.workspaces = [
    resolvedSummary("/repo/alpha"),
    resolvedSummary("/repo/beta"),
  ];
}

async function openTerminalFolderPopover(): Promise<{
  rerenderSurface: () => void;
}> {
  const view = renderBoundSurface("terminal-agent", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  await screen.findAllByTestId("folder-row");
  return view;
}

it("stages a TUI folder removal and discloses a shell under it on Update", async () => {
  teardownMocks.snapshot.mockImplementation((dropped: readonly string[]) =>
    dropped.includes("/repo/alpha")
      ? shellSnapshot("npm run dev", "sh-1", "terminal-agent")
      : { holders: [], stopTargets: [] },
  );

  await openTerminalFolderPopover();
  fireEvent.click(screen.getByRole("button", { name: "Remove alpha" }));

  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();

  fireEvent.click(await screen.findByRole("button", { name: "Update" }));

  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
  expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
    "npm run dev",
  );
  expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
    "Shell",
  );
  expect(teardownMocks.snapshot).toHaveBeenCalledWith(["/repo/alpha"]);

  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "terminal-agent",
      workspacePath: "/repo/alpha",
    });
  });
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
});

it("re-discloses when TUI staging mutates under an open confirmation", async () => {
  seedResolvedBindingMetadata();
  teardownMocks.snapshot.mockImplementation(() =>
    shellSnapshot("npm run dev", "sh-1", "terminal-agent"),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

  act(() => {
    useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
      entries: [newWorktreeIntent("/repo/alpha", "feat-b")],
    });
  });

  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

  await waitFor(() => {
    expect(mutationMocks.createWorktree).toHaveBeenCalledTimes(1);
  });
  const createArg = mutationMocks.createWorktree.mock.calls[0]?.[0] as {
    readonly entries: ReadonlyArray<{
      readonly branch?: { readonly name?: string };
    }>;
  };
  expect(createArg.entries[0]?.branch?.name).toBe("feat-b");
});

it("commits the disclosed TUI draft when staging is unchanged", async () => {
  seedResolvedBindingMetadata();
  teardownMocks.snapshot.mockImplementation(() =>
    shellSnapshot("npm run dev", "sh-1", "terminal-agent"),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

  await waitFor(() => {
    expect(mutationMocks.createWorktree).toHaveBeenCalledTimes(1);
  });
  const createArg = mutationMocks.createWorktree.mock.calls[0]?.[0] as {
    readonly entries: ReadonlyArray<{
      readonly branch?: { readonly name?: string };
    }>;
  };
  expect(createArg.entries[0]?.branch?.name).toBe("feat-a");
});

function deferredValue(): {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
} {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function drainMicrotasks(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  });
}

it("awaits a disclosed shell stop before worktree.create", async () => {
  seedResolvedBindingMetadata();
  teardownMocks.snapshot.mockImplementation(() =>
    shellSnapshot("npm run dev", "sh-1", "terminal-agent"),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  const stop = deferredValue();
  teardownStopMocks.stopShell.mockImplementation(() => stop.promise);

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));

  await waitFor(() => {
    expect(teardownStopMocks.stopShell).toHaveBeenCalledWith({
      hostId: "host-test",
      epicId: "epic-1",
      commandId: "sh-1",
    });
  });
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();

  act(() => {
    stop.resolve({});
  });
  await waitFor(() => {
    expect(mutationMocks.createWorktree).toHaveBeenCalledTimes(1);
  });
});

it("keeps the dialog open and skips create when a disclosed stop fails", async () => {
  seedResolvedBindingMetadata();
  teardownMocks.snapshot.mockImplementation(() =>
    shellSnapshot("npm run dev", "sh-1", "terminal-agent"),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  teardownStopMocks.stopShell.mockRejectedValue(
    new Error("shell still running"),
  );

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));

  expect(
    (await screen.findByTestId("teardown-holder-failure")).textContent,
  ).toBe("shell still running");
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
});

it("discloses idle-chat folder removal when a live shell is under the folder", async () => {
  teardownMocks.snapshot.mockImplementation((dropped: readonly string[]) =>
    dropped.includes("/repo/alpha")
      ? shellSnapshot("npm run dev", "sh-1", "chat")
      : { holders: [], stopTargets: [] },
  );

  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(
    (
      await screen.findAllByRole("button", {
        name: /^(?:Move|Remove) alpha(?: to Recent)?$/,
      })
    )[0],
  );

  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
  expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
    "npm run dev",
  );
  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
  await waitFor(() => {
    expect(teardownStopMocks.stopShell).toHaveBeenCalled();
  });
  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "chat",
      workspacePath: "/repo/alpha",
    });
  });
});

it("keeps a newer TUI draft after an in-flight commit of an older capture", async () => {
  seedResolvedBindingMetadata();
  let releaseCreate: ((value: unknown) => void) | null = null;
  mutationMocks.createWorktree.mockImplementation(
    () =>
      new Promise((resolve) => {
        releaseCreate = resolve;
      }),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  await waitFor(() => {
    expect(mutationMocks.createWorktree).toHaveBeenCalledTimes(1);
  });

  act(() => {
    useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
      entries: [newWorktreeIntent("/repo/alpha", "feat-b")],
    });
  });
  act(() => {
    releaseCreate?.({
      perEntry: [
        {
          workspacePath: "/repo/alpha",
          ok: true,
          worktreePath: "/wt/alpha",
          branch: "feat-a",
          errorMessage: null,
        },
      ],
    });
  });

  await waitFor(() => {
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(TERMINAL_STAGING_KEY)
      ]?.entries[0],
    ).toMatchObject({ branch: { name: "feat-b" } });
  });
});

it("stops a chat turn once and does not re-stop expanded agent.stop-consequence shells", async () => {
  seedResolvedBindingMetadata();
  const turn = chatTurnHolder(
    "Owner is working. Stopping the agent also stops its background shells and clears queued messages",
  );
  const shell = shellHolder("sleep 1", "chat");
  teardownMocks.snapshot.mockImplementation(() => ({
    holders: [
      { ...turn, holderKey: teardownHolderKey(turn, undefined) },
      { ...shell, holderKey: teardownHolderKey(shell, undefined) },
    ],
    stopTargets: [
      {
        kind: "chat-turn",
        holderKey: teardownHolderKey(turn, undefined),
      },
    ],
  }));
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
  expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
    "sleep 1",
  );
  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

  await waitFor(() => {
    expect(teardownStopMocks.stopAgent).toHaveBeenCalledTimes(1);
  });
  expect(teardownStopMocks.stopShell).not.toHaveBeenCalled();
  await waitFor(() => {
    expect(mutationMocks.createWorktree).toHaveBeenCalledTimes(1);
  });
});

it("does not apply a cancelled teardown after a newer confirm starts", async () => {
  seedResolvedBindingMetadata();
  teardownMocks.snapshot.mockImplementation(() =>
    shellSnapshot("npm run dev", "sh-1", "terminal-agent"),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  const firstStop = deferredValue();
  const secondStop = deferredValue();
  teardownStopMocks.stopShell
    .mockImplementationOnce(() => firstStop.promise)
    .mockImplementationOnce(() => secondStop.promise);

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
  await waitFor(() => {
    expect(teardownStopMocks.stopShell).toHaveBeenCalledTimes(1);
  });
  fireEvent.click(screen.getByTestId("teardown-commit-cancel"));

  act(() => {
    useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
      entries: [newWorktreeIntent("/repo/alpha", "feat-b")],
    });
  });
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  await screen.findAllByTestId("folder-row");
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
  await waitFor(() => {
    expect(teardownStopMocks.stopShell).toHaveBeenCalledTimes(2);
  });

  act(() => {
    firstStop.resolve({});
  });
  await drainMicrotasks();
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();

  act(() => {
    secondStop.resolve({});
  });
  await waitFor(() => {
    expect(mutationMocks.createWorktree).toHaveBeenCalledTimes(1);
  });
  const createArg = mutationMocks.createWorktree.mock.calls[0]?.[0] as {
    readonly entries: ReadonlyArray<{
      readonly branch?: { readonly name?: string };
    }>;
  };
  expect(createArg.entries[0]?.branch?.name).toBe("feat-b");
});

it("does not stop holders when a staged create cannot apply after confirm", async () => {
  seedResolvedBindingMetadata();
  teardownMocks.snapshot.mockImplementation(() =>
    shellSnapshot("npm run dev", "sh-1", "terminal-agent"),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
  act(() => {
    useWorktreeIntentStagingStore
      .getState()
      .setSuspendedWorkspacePaths(TERMINAL_STAGING_KEY, ["/repo/alpha"]);
  });
  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

  expect(await screen.findByTestId("teardown-commit-refusal")).toBeTruthy();
  expect(teardownStopMocks.stopShell).not.toHaveBeenCalled();
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
});

it("does not apply remove or create if the user cancels during in-flight teardown", async () => {
  seedResolvedBindingMetadata();
  teardownMocks.snapshot.mockImplementation(() =>
    shellSnapshot("npm run dev", "sh-1", "terminal-agent"),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  const stop = deferredValue();
  teardownStopMocks.stopShell.mockImplementation(() => stop.promise);

  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
  await waitFor(() => {
    expect(teardownStopMocks.stopShell).toHaveBeenCalled();
  });
  fireEvent.click(screen.getByTestId("teardown-commit-cancel"));
  act(() => {
    stop.resolve({});
  });
  await drainMicrotasks();
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(TERMINAL_STAGING_KEY)
    ]?.entries[0],
  ).toMatchObject({ branch: { name: "feat-a" } });
});

it("applies only the disclosed folder removal and leaves a staged draft intact", async () => {
  teardownMocks.snapshot.mockImplementation((dropped: readonly string[]) =>
    dropped.includes("/repo/beta")
      ? shellSnapshot("npm run dev", "sh-1", "chat")
      : { holders: [], stopTargets: [] },
  );
  useWorktreeIntentStagingStore.getState().stageIntent(CHAT_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });

  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(
    (
      await screen.findAllByRole("button", {
        name: /^(?:Move|Remove) beta(?: to Recent)?$/,
      })
    )[0],
  );
  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
  fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "chat",
      workspacePath: "/repo/beta",
    });
  });
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(CHAT_STAGING_KEY)
    ]?.entries[0],
  ).toMatchObject({
    workspacePath: "/repo/alpha",
    branch: { name: "feat-a" },
  });
});

it("restores a same-folder draft when a removal disclosure is dismissed", async () => {
  teardownMocks.snapshot.mockImplementation((dropped: readonly string[]) =>
    dropped.includes("/repo/alpha")
      ? shellSnapshot("npm run dev", "sh-1", "chat")
      : { holders: [], stopTargets: [] },
  );
  useWorktreeIntentStagingStore.getState().stageIntent(CHAT_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });

  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(
    (
      await screen.findAllByRole("button", {
        name: /^(?:Move|Remove) alpha(?: to Recent)?$/,
      })
    )[0],
  );
  expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
  expect(screen.queryByTestId("teardown-commit-defer")).toBeNull();
  fireEvent.click(screen.getByTestId("teardown-commit-cancel"));

  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(CHAT_STAGING_KEY)
    ]?.entries[0],
  ).toMatchObject({
    workspacePath: "/repo/alpha",
    branch: { name: "feat-a" },
  });
});

it("keeps location selection enabled while the workspace snapshot is loading", async () => {
  seedResolvedBindingMetadata();
  listByPathsMocks.isLoading = true;
  await openTerminalFolderPopover();
  const triggers = await screen.findAllByTestId("folder-location-trigger");
  expect(triggers.length).toBeGreaterThan(0);
  for (const trigger of triggers) {
    expect(trigger instanceof HTMLButtonElement && trigger.disabled).toBe(
      false,
    );
  }
});

it("keeps location selection enabled while a folder Update is in flight", async () => {
  seedResolvedBindingMetadata();
  mutationMocks.createPending = true;
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  await openTerminalFolderPopover();
  const update = await screen.findByTestId("folder-update");
  expect(update instanceof HTMLButtonElement && update.disabled).toBe(true);
  const triggers = screen.getAllByTestId("folder-location-trigger");
  expect(triggers.length).toBeGreaterThan(0);
  for (const trigger of triggers) {
    expect(trigger instanceof HTMLButtonElement && trigger.disabled).toBe(
      false,
    );
  }
});

it("stages a location change from the last resolved snapshot while a refresh is pending", async () => {
  seedResolvedBindingMetadata();
  const view = await openTerminalFolderPopover();
  listByPathsMocks.workspaces = listByPathsMocks.workspaces.map(
    (workspace) => ({
      ...workspace,
      resolvedAt: null,
      isGitRepo: false,
    }),
  );
  listByPathsMocks.isLoading = true;
  view.rerenderSurface();
  const alphaRow = screen
    .getAllByTestId("folder-row")
    .find((row) => row.getAttribute("data-path") === "/repo/alpha");
  expect(alphaRow).toBeTruthy();
  if (alphaRow === undefined) return;
  fireEvent.click(within(alphaRow).getByTestId("folder-location-trigger"));
  fireEvent.click(within(alphaRow).getByTestId("folder-location-worktree"));
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(TERMINAL_STAGING_KEY)
    ]?.entries[0],
  ).toMatchObject({
    workspacePath: "/repo/alpha",
    kind: "worktree",
  });
});

it("acknowledges a captured create that committed after Discard cancelled the run", async () => {
  seedResolvedBindingMetadata();
  const onBindingCommitted = vi.fn();
  let releaseCreate:
    | ((value: { perEntry: readonly unknown[] }) => void)
    | null = null;
  mutationMocks.createWorktree.mockImplementation(
    () =>
      new Promise((resolve) => {
        releaseCreate = resolve;
      }),
  );
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  renderBoundSurface("terminal-agent", true, onBindingCommitted, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  await waitFor(() => {
    expect(mutationMocks.createWorktree).toHaveBeenCalled();
  });
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const discard = await screen.findByTestId("folder-discard-staged");
  expect(discard instanceof HTMLButtonElement).toBe(true);
  if (!(discard instanceof HTMLButtonElement)) return;
  expect(discard.disabled).toBe(true);
  fireEvent.click(discard);
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(TERMINAL_STAGING_KEY)
    ],
  ).toBeDefined();
  act(() => {
    releaseCreate?.({
      perEntry: [
        {
          workspacePath: "/repo/alpha",
          ok: true,
          worktreePath: "/wt/feat-a",
          branch: "feat-a",
          errorMessage: null,
        },
      ],
    });
  });
  await waitFor(() => {
    expect(onBindingCommitted).toHaveBeenCalledWith(["/repo/alpha"]);
  });
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(TERMINAL_STAGING_KEY)
    ],
  ).toBeUndefined();
});

it("acknowledges a host-committed folder removal even if Discard cancelled the run", async () => {
  seedResolvedBindingMetadata();
  const onBindingCommitted = vi.fn();
  let releaseRemove: ((value: unknown) => void) | null = null;
  mutationMocks.removeBindingFolder.mockImplementation(
    () =>
      new Promise((resolve) => {
        releaseRemove = resolve;
      }),
  );
  renderBoundSurface("terminal-agent", true, onBindingCommitted, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove alpha" }));
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "terminal-agent",
      workspacePath: "/repo/alpha",
    });
  });
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(await screen.findByTestId("folder-discard-staged"));
  act(() => {
    releaseRemove?.({});
  });
  await waitFor(() => {
    expect(onBindingCommitted).toHaveBeenCalledWith(["/repo/alpha"]);
  });
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(TERMINAL_STAGING_KEY)
    ],
  ).toBeUndefined();
});

it("disables Discard while a captured folder commit is in flight", async () => {
  seedResolvedBindingMetadata();
  mutationMocks.removeBindingFolder.mockImplementation(
    () => new Promise(() => undefined),
  );
  await openTerminalFolderPopover();
  fireEvent.click(screen.getByRole("button", { name: "Remove alpha" }));
  expect(screen.getByTestId("folder-discard-staged")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalled();
  });
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  await screen.findAllByTestId("folder-row");
  const discard = screen.getByTestId("folder-discard-staged");
  expect(discard.getAttribute("aria-disabled")).toBe("true");
  expect(discard.className).toContain("pointer-events-none");
});

it("preserves dirty-without-resume after Discard of a staged overlay", async () => {
  seedResolvedBindingMetadata();
  folderActionsMocks.pickAndPrepareFolders.mockResolvedValue({
    folders: [
      {
        workspacePath: "/repo/gamma",
        workspaceName: "gamma",
        repoIdentifier: { owner: "acme", repo: "app" },
        repoUrl: null,
      },
    ],
  });
  mutationMocks.addBindingFolder.mockResolvedValue({});
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  await openTerminalFolderPopover();
  fireEvent.click(screen.getByTestId("folder-add"));
  await waitFor(() => {
    expect(mutationMocks.addBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "terminal-agent",
      workspacePath: "/repo/gamma",
    });
  });
  fireEvent.click(await screen.findByTestId("folder-discard-staged"));
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(TERMINAL_STAGING_KEY)
    ],
  ).toBeUndefined();
  const update = screen.getByTestId("folder-update");
  expect(update instanceof HTMLButtonElement && update.disabled).toBe(false);
});

it("discards a staged location draft without a host RPC", async () => {
  seedResolvedBindingMetadata();
  useWorktreeIntentStagingStore.getState().stageIntent(TERMINAL_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  await openTerminalFolderPopover();
  fireEvent.click(await screen.findByTestId("folder-discard-staged"));
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(TERMINAL_STAGING_KEY)
    ],
  ).toBeUndefined();
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
  expect(screen.queryByTestId("workspace-summary-draft")).toBeNull();
});

it("discards a staged folder removal without a host RPC", async () => {
  await openTerminalFolderPopover();
  fireEvent.click(screen.getByRole("button", { name: "Remove alpha" }));
  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByTestId("folder-discard-staged"));
  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Remove alpha" })).toBeTruthy();
});

async function openThreeFolderTerminalPopover(
  onBindingCommitted: ((paths: ReadonlyArray<string>) => void) | null,
): Promise<void> {
  renderBoundSurface(
    "terminal-agent",
    true,
    onBindingCommitted,
    THREE_FOLDER_BINDING,
  );
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  await screen.findAllByTestId("folder-row");
}

async function stageTwoFolderRemovalsAndUpdate(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Remove alpha" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove gamma" }));
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
}

it("settles and keeps both staged removals when the first folder rejects", async () => {
  const onBindingCommitted = vi.fn();
  mutationMocks.removeBindingFolder.mockRejectedValueOnce(
    new Error("folder in use"),
  );
  await openThreeFolderTerminalPopover(onBindingCommitted);
  await stageTwoFolderRemovalsAndUpdate();
  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(1);
  });
  await waitFor(() => {
    expect(toastMocks.reportableErrorToast).toHaveBeenCalled();
  });
  expect(onBindingCommitted).not.toHaveBeenCalled();
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
  const firstToast = toastMocks.reportableErrorToast.mock.calls[0];
  expect(String(firstToast[0])).toContain("alpha");
  expect(firstToast[2]).toMatchObject({
    title: "Folder update incomplete",
  });
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const discard = await screen.findByTestId("folder-discard-staged");
  expect(discard.getAttribute("aria-disabled")).toBeNull();
  const update = screen.getByTestId("folder-update");
  expect(update instanceof HTMLButtonElement && update.disabled).toBe(false);
  mutationMocks.removeBindingFolder.mockClear();
  mutationMocks.removeBindingFolder.mockResolvedValue({});
  fireEvent.click(update);
  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(2);
  });
});

it("acknowledges a committed earlier removal when a later folder rejects", async () => {
  const onBindingCommitted = vi.fn();
  mutationMocks.removeBindingFolder
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("folder in use"));
  await openThreeFolderTerminalPopover(onBindingCommitted);
  await stageTwoFolderRemovalsAndUpdate();
  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(2);
  });
  await waitFor(() => {
    expect(onBindingCommitted).toHaveBeenCalledWith(["/repo/alpha"]);
  });
  expect(toastMocks.reportableErrorToast).toHaveBeenCalled();
  const laterToast = toastMocks.reportableErrorToast.mock.calls[0];
  expect(String(laterToast[0])).toContain("gamma");
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  const discard = await screen.findByTestId("folder-discard-staged");
  expect(discard.getAttribute("aria-disabled")).toBeNull();
  const update = screen.getByTestId("folder-update");
  expect(update instanceof HTMLButtonElement && update.disabled).toBe(false);
  mutationMocks.removeBindingFolder.mockClear();
  mutationMocks.removeBindingFolder.mockResolvedValue({});
  fireEvent.click(update);
  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(1);
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "terminal-agent",
      workspacePath: "/repo/gamma",
    });
  });
});

describe("the chat chip is the composer's picker", () => {
  const COMPUTER = hostScopeOptionFixture({
    hostId: "host-test",
    name: "windows-test-machine",
    platform: "win32-x64",
    isLocalMachine: true,
    isActive: true,
  });

  function sandboxRow(
    hostId: string,
    name: string,
    summary: Parameters<typeof sandboxSummaryFixture>[0],
  ): HostScopeOption {
    return hostScopeOptionFixture({
      hostId,
      name,
      isLocalMachine: false,
      isActive: false,
      connectable: true,
      kind: "sandbox",
      sandbox: {
        state: "awake",
        frozen: false,
        ownerKind: "unknown",
        teamOwned: false,
        summary: sandboxSummaryFixture({
          id: `sbx-${hostId}`,
          hostId,
          displayName: name,
          state: "awake",
          ...summary,
        }),
      },
    });
  }

  const AGENT_SANDBOX = sandboxRow("box-agent", "e2e-sbx-agent-1", {
    burst: true,
    idleMinutes: 2,
    createdByAgentId: "agent-1",
    createdByTaskId: "epic-1",
    createdBy: { userId: "u1", displayName: "Ada" },
  });
  const STARTED = sandboxRow("box-started", "e2e-sbx-p1", {
    createdBy: { userId: "u1", displayName: "Ada" },
  });
  const AUTOMATIONS = sandboxRow("box-automations", "Automations", {
    kind: "automation",
    createdBy: { userId: "u1", displayName: "Ada" },
  });

  const CATALOGUE: SandboxCatalogue = {
    providers: [
      {
        provider: "firecracker",
        os: ["linux"],
        shape: {
          cpuMin: 1,
          cpuMax: 16,
          cpuStep: 1,
          memoryPerCpuMinMb: 1024,
          memoryPerCpuMaxMb: 8192,
          memoryMinMb: 1024,
          memoryMaxMb: 65536,
          memoryStepMb: 512,
          diskMinMb: 10240,
          diskMaxMb: 102400,
          diskDefaultMb: 20480,
        },
        suspendFidelity: "memory",
        stoppedStorage: "snapshot",
        wakeClass: "resume",
        shapes: [{ cpus: 2, memoryMb: 4096, diskMb: 20480, default: true }],
        dockerInGuest: true,
        creatable: true,
        notCreatableReason: null,
        regions: [
          {
            id: "us-east",
            label: "US East",
            fromPriceMcPerHour: { awakeMc: 210, suspendedMc: 4, stoppedMc: 2 },
            pricing: null,
          },
        ],
      },
    ],
  };

  const onForkOnHost = vi.fn<(hostId: string) => void>();
  const onForkOnNewSandbox = vi.fn<(target: NewStagedSandboxTarget) => void>();

  function openChip(): void {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <HostWorkspaceSelector
            disabled={false}
            surface={{
              kind: "chat",
              hostId: "host-test",
              epicId: "epic-1",
              tabId: "tab-1",
              ownerId: "owner-1",
              binding: BINDING,
              isOwnerActive: false,
              hasActiveTurn: false,
              ownerLabel: "Owner",
              inFlightWorktreeIntent: null,
              failedWorktreePaths: [],
              queueEdit: null,
              missingWorktreePaths: [],
              bindingResolved: true,
              onBindingCommitted: null,
              onForkOnHost,
              onForkOnNewSandbox,
            }}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
  }

  /**
   * Supplemental facts are already inside the option. There is no disclosure
   * to open, and reading them does not pick the row or wake the sandbox.
   */
  function openHostDetails(row: HTMLElement): HTMLElement {
    expect(row.querySelector("details")).toBeNull();
    expect(onForkOnHost).not.toHaveBeenCalled();
    expect(onForkOnNewSandbox).not.toHaveBeenCalled();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    return row;
  }

  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u1", username: "ada" },
    });
    chipMocks.hosts = [COMPUTER, AGENT_SANDBOX, STARTED, AUTOMATIONS];
    chipMocks.task = {
      epicId: "epic-1",
      hosts: [AGENT_SANDBOX, AUTOMATIONS].map((host) => ({
        hostId: host.hostId,
        label: host.name,
        principal: { kind: "user", id: "u1" },
        reach: "same_principal",
        sandboxEnd: null,
      })),
      groups: [],
      collaborators: null,
    };
    chipMocks.catalogue = CATALOGUE;
    chipMocks.user = userWith(
      userSubscription({
        totalPlanCredits: 1_000,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [teamSubscription(1_000)],
    );
    chipMocks.costs = null;
    useStagedSandboxStore.setState({ bySurface: {} });
    vi.mocked(wakeSandboxOnPick).mockClear();
  });

  afterEach(() => {
    chipMocks.hosts = null;
    chipMocks.task = null;
    chipMocks.user = null;
    chipMocks.catalogue = null;
    chipMocks.costs = null;
    onForkOnHost.mockReset();
    onForkOnNewSandbox.mockReset();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("lists In this task, Yours, Sandboxes you started and the New group, with a search and the Settings footer", () => {
    openChip();

    const order = Array.from(document.querySelectorAll("[data-testid]"))
      .map((element) => element.getAttribute("data-testid"))
      .filter((id) =>
        [
          "host-switcher-in-this-task",
          "host-switcher-yours",
          "host-switcher-sandboxes-you-started",
        ].includes(id ?? ""),
      );
    expect(order).toEqual([
      "host-switcher-in-this-task",
      "host-switcher-yours",
      "host-switcher-sandboxes-you-started",
    ]);
    expect(
      screen.getByTestId("host-switcher-sandboxes-you-started").textContent,
    ).toContain("Sandboxes you started");
    expect(
      Array.from(document.querySelectorAll("[cmdk-group-heading]")).map(
        (heading) => heading.textContent,
      ),
    ).toContain(
      "New sandbox · a computer in the cloud, billed by the hour while awake",
    );
    expect(screen.getByPlaceholderText("Search computers")).toBeDefined();
    expect(
      screen.getByTestId("host-switcher-manage-sandboxes").textContent,
    ).toBe("Manage sandboxes in Settings");
    // Collapsed behind its count until opened.
    expect(
      screen.queryByTestId("settings-host-switcher-option-box-started"),
    ).toBeNull();
  });

  it("lists the task's agent sandbox with who created it, when it goes, and whose it is", () => {
    openChip();

    const row = screen.getByTestId("settings-host-switcher-option-box-agent");
    expect(screen.getByTestId("host-switcher-in-this-task").contains(row)).toBe(
      true,
    );
    expect(row.textContent).toContain("e2e-sbx-agent-1");
    expect(openHostDetails(row).textContent).toContain(
      "Agent sandbox · created by Planner · destroys itself after 2 idle min",
    );
    expect(
      within(row).getByTestId("host-option-environment-box-agent").textContent,
    ).toBe("Personal");
    expect(
      screen.queryByTestId("settings-host-switcher-option-box-automations"),
    ).toBeNull();
  });

  it("lists an agent sandbox created for the task even before the task's hosts include it", () => {
    chipMocks.task = {
      epicId: "epic-1",
      hosts: [],
      groups: [],
      collaborators: null,
    };
    openChip();

    const row = screen.getByTestId("settings-host-switcher-option-box-agent");
    expect(screen.getByTestId("host-switcher-in-this-task").contains(row)).toBe(
      true,
    );
    expect(openHostDetails(row).textContent).toContain(
      "Agent sandbox · created by Planner · destroys itself after 2 idle min",
    );
  });

  it("says the computer's OS and that it is active, and the funded New row's price", () => {
    openChip();

    const computer = screen.getByTestId(
      "settings-host-switcher-option-host-test",
    );
    expect(
      within(computer).getByText("Computer").classList.contains("sr-only"),
    ).toBe(true);
    expect(within(computer).getByText("windows-test-machine")).toBeDefined();
    expect(openHostDetails(computer).textContent).toContain("Windows · Active");
    expect(screen.getByText("New Personal sandbox")).toBeDefined();
    expect(
      screen.getByText(
        "Linux · 2 vCPU · 4 GB · $0.21 an hour while awake · uses your credits",
      ),
    ).toBeDefined();
  });

  it("says whose a sandbox the person started is and what it cost today", () => {
    chipMocks.costs = {
      sandboxes: [
        {
          sandboxId: "sbx-box-started",
          currentRateMillicreditsPerHour: 120,
          state: "awake",
          frozen: false,
          charged: {
            computeMillicredits: 0,
            storageMillicredits: 0,
            sinceCreatedAt: 0,
          },
          pendingMillicredits: 0,
          segments: [],
          todayMillicredits: 30,
          todayAwakeMs: null,
          history: [],
        },
      ],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 30,
      todayByEnvironment: [],
    };
    openChip();

    fireEvent.click(
      screen.getByTestId("host-switcher-sandboxes-you-started-toggle"),
    );

    const row = screen.getByTestId("settings-host-switcher-option-box-started");
    expect(openHostDetails(row).textContent).toContain(
      "Personal · $0.03 today",
    );
  });

  it("hands a New row's pick to the fork, staging nothing", () => {
    openChip();

    fireEvent.click(screen.getByText("New Personal sandbox"));

    expect(onForkOnNewSandbox).toHaveBeenCalledTimes(1);
    const [{ name, ...target }] = onForkOnNewSandbox.mock.calls[0];
    expect(name).toMatch(/^sandbox-[0-9a-z]{4}$/);
    expect(target).toEqual({
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: 20_480,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      wakeString: "Suspend keeps memory",
    });
    expect(useStagedSandboxStore.getState().bySurface).toEqual({});
    expect(onForkOnHost).not.toHaveBeenCalled();
  });

  it("forks onto the host a host row names", () => {
    openChip();

    fireEvent.click(
      screen.getByTestId("settings-host-switcher-option-box-agent"),
    );

    expect(onForkOnHost).toHaveBeenCalledWith("box-agent");
    expect(onForkOnNewSandbox).not.toHaveBeenCalled();
  });

  it("says no host of the person's matches, and where the others are", () => {
    openChip();

    fireEvent.change(screen.getByPlaceholderText("Search computers"), {
      target: { value: "zzz" },
    });

    expect(
      screen.getByTestId("host-switcher-composer-no-match").textContent,
    ).toContain(
      'No host of yours matches "zzz".Other members\' and agent sandboxes are in Settings.',
    );
  });
});
