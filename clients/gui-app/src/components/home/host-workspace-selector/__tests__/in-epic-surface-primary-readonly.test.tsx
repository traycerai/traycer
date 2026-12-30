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
import type { SandboxStagingTask } from "@/components/composer/use-sandbox-staging";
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
import { readLastLiveChat } from "@/stores/chats/last-live-chat";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { QUEUE_EDIT_FOLDERS_FIXED_NOTE } from "@/components/home/host-workspace-selector/workspace-run-item";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  clearMoveDestinationPick,
  openQueueEditStaging,
  queueEditStagingKey,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";

// ── Hook mocks: the real InEpicSurface pulls host/query/mutation hooks; every
// write that can overlap on separate rows uses a real mutation observer. ──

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
  removeBindingFolder: vi
    .fn<(variables: unknown) => Promise<object>>()
    .mockResolvedValue({}),
  setEntryMode: vi.fn<(variables: unknown) => Promise<object>>(),
  importWorktree: vi.fn<(variables: unknown) => Promise<object>>(),
  trackWrite: vi.fn(),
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
  loading: null as "directory" | "registry" | null,
  directoryLabel: null as string | null,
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
    isLoading: chipMocks.loading === "directory",
    data:
      chipMocks.loading && chipMocks.directoryLabel === null
        ? []
        : [
            {
              hostId: "host-test",
              label: chipMocks.directoryLabel ?? "Test host",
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
vi.mock("@/hooks/worktree/use-worktree-set-entry-mode-mutation", async () => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    useWorktreeSetEntryModeForClient: () =>
      useMutation({
        mutationFn: (variables: unknown): Promise<object> =>
          mutationMocks.setEntryMode(variables),
      }),
  };
});
vi.mock("@/lib/worktree/user-worktree-analytics", () => ({
  trackUserInitiatedWorktreeWrite: mutationMocks.trackWrite,
}));
vi.mock("@/hooks/worktree/use-worktree-import-mutation", async () => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    useWorktreeImportForClient: () =>
      useMutation({
        mutationFn: (variables: unknown): Promise<object> =>
          mutationMocks.importWorktree(variables),
      }),
  };
});
vi.mock("@/hooks/worktree/use-worktree-create-mutation", () => ({
  useWorktreeCreateForClient: () => ({
    mutate: mutationMocks.createWorktree,
    mutateAsync: mutationMocks.createWorktree,
    isPending: mutationMocks.createPending,
  }),
}));
vi.mock(
  "@/hooks/workspace/use-workspace-binding-remove-entry-mutation",
  async () => {
    const { useMutation } = await import("@tanstack/react-query");
    return {
      useWorkspaceBindingRemoveEntryForClient: () =>
        useMutation({
          mutationFn: (variables: unknown): Promise<object> =>
            mutationMocks.removeBindingFolder(variables),
          onError: () => {
            toastMocks.reportableErrorToast("Couldn't remove this folder.");
          },
        }),
      usePendingRemoveBindingEntryPaths: () => new Set<string>(),
    };
  },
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
        isLoading: chipMocks.loading !== null,
        listsResolved: chipMocks.loading === null,
        directoryResolved: chipMocks.loading !== "directory",
        hosts: chipMocks.hosts ?? [
          hostScopeOptionFixture({
            hostId: "host-test",
            name: "Test host",
          }),
        ],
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

import { requestAddFolder } from "@/stores/task-bots/add-folder-request-store";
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
let hasActiveTurn = false;
let inFlightWorktreeIntent: WorktreeIntent | null = null;
let failedWorktreePaths: readonly string[] = [];
let readOnly = false;
let folderless = false;
let queueEdit: {
  readonly queueItemId: string;
  readonly editSessionId: string;
  readonly carriesWorktreeIntent: boolean | null;
} | null = null;
function BoundSurfaceTree(props: {
  readonly kind: "chat";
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
          isOwnerActive: hasActiveTurn,
          hasActiveTurn,
          ownerLabel: "Owner",
          inFlightWorktreeIntent,
          failedWorktreePaths,
          queueEdit,
          missingWorktreePaths: [],
          bindingResolved: props.bindingResolved,
          onBindingCommitted: props.onBindingCommitted,
          onMoveToHost: null,
          readOnly,
          folderless,
        }}
      />
    </TooltipProvider>
  );
}

function renderBoundSurface(
  kind: "chat",
  bindingResolved: boolean,
  onBindingCommitted: ((paths: ReadonlyArray<string>) => void) | null,
  binding: WorktreeBinding,
): {
  rerenderSurface: () => void;
  rerenderWithBinding: (next: WorktreeBinding) => void;
} {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let nonce = 0;
  let shownBinding = binding;
  const tree = (nextNonce: number) => (
    <QueryClientProvider client={queryClient}>
      <BoundSurfaceTree
        kind={kind}
        bindingResolved={bindingResolved}
        onBindingCommitted={onBindingCommitted}
        binding={shownBinding}
        nonce={nextNonce}
      />
    </QueryClientProvider>
  );
  const view = render(tree(nonce));
  const rerenderSurface = (): void => {
    nonce += 1;
    view.rerender(tree(nonce));
  };
  return {
    rerenderSurface,
    rerenderWithBinding: (next) => {
      shownBinding = next;
      rerenderSurface();
    },
  };
}

beforeEach(() => {
  hasActiveTurn = false;
  inFlightWorktreeIntent = null;
  failedWorktreePaths = [];
  queueEdit = null;
  readOnly = false;
  folderless = false;
  recentMocks.prepareRecent.mockResolvedValue({ folders: [RECENT_FOLDER] });
  recentMocks.recordRecentAsync.mockResolvedValue({});
  mutationMocks.createWorktree.mockResolvedValue({ perEntry: [] });
  mutationMocks.removeBindingFolder.mockResolvedValue({});
  mutationMocks.setEntryMode.mockResolvedValue({});
  teardownStopMocks.stopShell.mockResolvedValue({});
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
  mutationMocks.trackWrite.mockReset();
  mutationMocks.importWorktree.mockReset();
  teardownStopMocks.stopShell.mockReset();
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

it("shows only the computer when the Assistant task excludes folders", () => {
  folderless = true;

  renderBoundSurface("chat", true, null, BINDING);

  expect(screen.getByTestId("settings-host-switcher")).toBeDefined();
  expect(screen.queryByRole("button", { name: /^beta/ })).toBeNull();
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

    await waitFor(() =>
      expect(mutationMocks.setEntryMode).toHaveBeenCalledTimes(1),
    );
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

it("shows a chat that takes no message its folders without a way to change them", async () => {
  seedResolvedBindingMetadata();
  readOnly = true;
  renderBoundSurface("chat", true, null, BINDING);

  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));

  const triggers = await screen.findAllByTestId("folder-location-trigger");
  expect(triggers).toHaveLength(BINDING.entries.length);
  for (const trigger of triggers) {
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
  }
  expect(screen.queryByTestId("workspace-readonly-note")).toBeNull();
});

it.each([
  { chat: "that takes no message", closed: true, picks: 0 },
  { chat: "that takes messages", closed: false, picks: 1 },
])(
  "answers the panel's Add folder for a chat $chat with $picks folder picks",
  ({ closed, picks }) => {
    seedResolvedBindingMetadata();
    readOnly = closed;
    renderBoundSurface("chat", true, null, BINDING);

    act(() => {
      requestAddFolder("owner-1", Date.now());
    });

    expect(folderActionsMocks.pickAndPrepareFolders).toHaveBeenCalledTimes(
      picks,
    );
  },
);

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

describe("InEpicSurface (chat owner)", () => {
  it("renders the primary pin read-only and offers NO Set-as-primary action on any bound row", async () => {
    renderBoundSurface("chat", true, null, BINDING);

    // Open the folder-rows popover from the collapsed summary.
    fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
    const rows = await screen.findAllByTestId("folder-row");
    expect(rows).toHaveLength(2);

    // The filled pin marks the bound primary (read-only display)...
    expect(screen.getByTestId("folder-primary-pin")).toBeTruthy();
    // ...and the collapsed chip agreed with it (isPrimary, not items[0]).
    expect(screen.getByRole("button", { name: /^beta/ }).textContent).toContain(
      "beta",
    );

    // No atomic set-primary RPC exists for a live binding - the action
    // must be absent on EVERY row of a bound surface.
    expect(screen.queryByTestId("folder-make-primary")).toBeNull();
    // The other row actions are still there (the rows are editable).
    expect(
      screen.getAllByRole("button", { name: /^(?:Move|Remove) / }).length,
    ).toBeGreaterThan(0);
  });
});

it("keeps the bound computer distinct from the active computer while names arrive", () => {
  const local = hostScopeOptionFixture({
    hostId: "other",
    name: "This computer",
  });
  chipMocks.loading = "directory";
  chipMocks.hosts = [local];
  try {
    const { rerenderSurface } = renderBoundSurface("chat", true, null, BINDING);
    expect(
      screen.getByRole("button", { name: "Host: Connecting…" }),
    ).toBeTruthy();
    chipMocks.loading = "registry";
    rerenderSurface();
    expect(
      screen.getByRole("button", { name: "Host: Connecting…" }),
    ).toBeTruthy();

    // A directory entry without a name carries its own id as the label.
    chipMocks.directoryLabel = "host-test";
    rerenderSurface();
    expect(
      screen.getByRole("button", { name: "Host: Connecting…" }),
    ).toBeTruthy();

    chipMocks.directoryLabel = "Build box";
    rerenderSurface();
    expect(
      screen.getByRole("button", { name: "Host: Build box" }),
    ).toBeTruthy();

    chipMocks.loading = null;
    chipMocks.hosts = [
      local,
      hostScopeOptionFixture({ hostId: "host-test", name: "Build box" }),
    ];
    rerenderSurface();
    expect(
      screen.getByRole("button", { name: "Host: Build box" }),
    ).toBeTruthy();
  } finally {
    chipMocks.loading = null;
    chipMocks.directoryLabel = null;
    chipMocks.hosts = null;
  }
});

it("disables the shared host switcher when the viewer cannot transfer the chat", () => {
  renderBoundSurface("chat", true, null, BINDING);

  const switcher = screen.getByRole("button", { name: "Host: Test host" });
  const switcherSlot = screen.getByTestId("host-workspace-selector-host-slot");
  expect(switcherSlot.className).toContain("flex-[0_1_auto]");
  expect(switcherSlot.className).toContain("max-w-[min(50cqw,50vw)]");
  expect(switcher.className).toContain("w-fit");
  expect(switcher.className).toContain("max-w-full");

  expect(switcher.hasAttribute("disabled")).toBe(true);
  fireEvent.click(switcher);
  expect(screen.queryByRole("listbox", { name: "Hosts" })).toBeNull();
  expect(screen.queryByTestId("composer-host-popover")).toBeNull();
});

it("shows Recent folders in a live chat picker", async () => {
  renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  expect(
    await screen.findByRole("button", { name: "Recent folders, 1" }),
  ).toBeTruthy();
});

it("keeps a live chat's folders with the branches its host answered, once its binding is resolved", () => {
  const previous = useAuthStore.getState();
  onTestFinished(() => {
    useAuthStore.setState(previous, true);
  });
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "user-test",
      userName: "User",
      email: "user@example.com",
    },
    contextMetadata: { userId: "user-test", username: "User" },
  });
  const chat = { epicId: "epic-1", chatId: "owner-1", hostId: "host-test" };
  listByPathsMocks.workspaces = [
    resolvedSummary("/repo/alpha"),
    { ...resolvedSummary("/repo/beta"), worktrees: [], mainBranch: "trunk" },
  ];

  renderBoundSurface("chat", false, null, BINDING);
  expect(readLastLiveChat("user-test", chat)).toBeNull();
  cleanup();

  renderBoundSurface("chat", true, null, BINDING);
  expect(readLastLiveChat("user-test", chat)?.folders).toEqual(
    BINDING.entries.map((entry, index) => ({
      entry,
      summary: listByPathsMocks.workspaces[index],
      missing: false,
    })),
  );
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

/** Signs `accountId` in with its own staged folders, until the test ends. */
function signInStagingAccount(accountId: string): void {
  const staging = useWorktreeIntentStagingStore;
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
  onTestFinished(() => {
    bindAccountPreferences(null);
    useAuthStore.setState(useAuthStore.getInitialState());
    staging.persist.setOptions({ name: worktreeIntentStagingKey(null) });
    localStorage.removeItem(worktreeIntentStagingKey(accountId));
  });
}

it("drops the default from an in-epic folder summary held across retirement", async () => {
  const accountId = "user-1";
  const staging = useWorktreeIntentStagingStore;
  const binding = { entries: [...BINDING.entries] };
  signInStagingAccount(accountId);
  mutationMocks.addBindingFolder.mockResolvedValue({});
  const committed = vi.fn<(paths: ReadonlyArray<string>) => void>();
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
});

it("keeps the default of a folder added back after a Clear when an older Locate's removal lands", async () => {
  const accountId = "user-1";
  const path = RECENT_FOLDER.workspacePath;
  signInStagingAccount(accountId);
  mutationMocks.addBindingFolder.mockResolvedValue({});
  const removal = Promise.withResolvers<object>();
  mutationMocks.removeBindingFolder.mockReturnValueOnce(removal.promise);
  folderActionsMocks.pickAndPrepareFolders.mockResolvedValueOnce({
    folders: [{ ...RECENT_FOLDER, workspacePath: "/repo/gamma" }],
  });
  listByPathsMocks.workspaces = [
    { ...resolvedSummary(path), presence: "absent" },
    resolvedSummary("/repo/beta"),
  ];
  const committed = vi.fn<(paths: ReadonlyArray<string>) => void>();
  const view = renderBoundSurface("chat", true, committed, {
    entries: [
      bindingEntry({ workspacePath: path, isPrimary: false }),
      bindingEntry({ workspacePath: "/repo/beta", isPrimary: true }),
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  fireEvent.click(await screen.findByTestId("folder-row-locate"));
  await waitFor(() =>
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(1),
  );

  act(() => {
    releaseRetiredAccountLocally({ accountId, legacyEmail: null });
    listByPathsMocks.workspaces = [resolvedSummary("/repo/beta")];
    view.rerenderWithBinding({
      entries: [bindingEntry({ workspacePath: "/repo/beta", isPrimary: true })],
    });
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Recent folders, 1" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add recent to context" }),
  );
  await waitFor(() => expect(committed).toHaveBeenCalledWith([path]));

  await act(async () => {
    removal.resolve({});
    await removal.promise;
  });
  await waitFor(() => expect(committed).toHaveBeenCalledTimes(2));
  act(() => {
    const summary = resolvedSummary(path);
    listByPathsMocks.workspaces = [
      {
        ...summary,
        worktrees: summary.worktrees.map((entry) => ({
          ...entry,
          head: "recent-head",
        })),
      },
      resolvedSummary("/repo/beta"),
    ];
    view.rerenderWithBinding({
      entries: [
        bindingEntry({ workspacePath: path, isPrimary: false }),
        bindingEntry({ workspacePath: "/repo/beta", isPrimary: true }),
      ],
    });
  });

  await waitFor(() =>
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(CHAT_STAGING_KEY)
      ]?.entries,
    ).toMatchObject([{ kind: "worktree", workspacePath: path }]),
  );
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

it("allows adding and removing folders during a turn, including the last folder", async () => {
  hasActiveTurn = true;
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
  const add = screen.getByTestId("folder-add");
  expect(add instanceof HTMLButtonElement && !add.disabled).toBe(true);
  expect(remove.disabled).toBe(false);
  fireEvent.click(remove);

  await waitFor(() => {
    expect(mutationMocks.removeBindingFolder).toHaveBeenCalledWith({
      epicId: "epic-1",
      ownerId: "owner-1",
      ownerKind: "chat",
      workspacePath: "/repo/alpha",
    });
  });
});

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

it("shows the Local binding after returning to a computer and reloading", async () => {
  signInStagingAccount("user-1");
  seedResolvedBindingMetadata();
  const staging = useWorktreeIntentStagingStore;
  const path = "/repo/alpha";
  staging.getState().stageIntent(CHAT_STAGING_KEY, {
    entries: [{ ...newWorktreeIntent(path, "prior-branch"), isPrimary: true }],
  });
  const view = renderBoundSurface("chat", true, null, {
    entries: [
      {
        ...bindingEntry({ workspacePath: path, isPrimary: true }),
        branch: null,
      },
    ],
  });
  const chip = () =>
    screen.getByTestId("workspace-summary-trigger").textContent;
  expect(chip()).toContain("prior-branch");
  act(() =>
    clearMoveDestinationPick({
      chatId: CHAT_STAGING_KEY.ownerId,
      epicId: CHAT_STAGING_KEY.epicId,
      targetHostId: CHAT_STAGING_KEY.hostId,
    }),
  );
  expect(chip()).toContain("main");
  await act(async () => {
    await staging.persist.rehydrate();
  });
  view.rerenderSurface();
  fireEvent.click(screen.getByTestId("workspace-summary-trigger"));
  const row = await findAlphaRowOpen();
  expect(
    within(row).getByTestId("folder-location-trigger").textContent,
  ).toContain("Local");
  expect(row.textContent).toContain("main");
});

async function openChatFolderPopover(): Promise<{
  rerenderSurface: () => void;
}> {
  const view = renderBoundSurface("chat", true, null, BINDING);
  fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
  await screen.findAllByTestId("folder-row");
  return view;
}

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

it.each(["remove", "local", "import"] as const)(
  "acknowledges both overlapping %s choices on separate folders",
  async (action) => {
    const paths = ["/repo/alpha", "/repo/beta"];
    const committed = vi.fn();
    const calls = {
      remove: mutationMocks.removeBindingFolder,
      local: mutationMocks.setEntryMode,
      import: mutationMocks.importWorktree,
    };
    const first = Promise.withResolvers<object>();
    const second = Promise.withResolvers<object>();
    calls[action]
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    listByPathsMocks.workspaces = paths.map((path) => {
      const summary = resolvedSummary(path);
      return {
        ...summary,
        worktrees: [
          ...summary.worktrees,
          {
            worktreePath: path + "-wt",
            branch: "adopted",
            head: null,
            isMain: false,
            isLocked: false,
          },
        ],
      };
    });
    useWorktreeIntentStagingStore.getState().stageIntent(CHAT_STAGING_KEY, {
      entries: paths.map((path) => newWorktreeIntent(path, "proposed")),
    });
    renderBoundSurface("chat", true, committed, BINDING);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^beta/ }));
    for (const path of paths) {
      const row = (await screen.findAllByTestId("folder-row")).find(
        (item) => item.getAttribute("data-path") === path,
      );
      if (row === undefined) throw new Error("missing folder row");
      const folder = within(row);
      if (action === "remove") {
        await user.click(
          folder.getByRole("button", { name: /^(Move|Remove) (alpha|beta)/ }),
        );
      } else {
        await user.click(folder.getByTestId("folder-location-trigger"));
        if (action === "local") {
          await user.click(folder.getByTestId("folder-location-local"));
        } else {
          await user.click(folder.getByTestId("folder-location-existing"));
          await user.click(
            await folder.findByTestId("folder-location-import-" + path + "-wt"),
          );
        }
      }
    }
    expect(calls[action]).toHaveBeenCalledTimes(2);
    await act(async () => {
      first.resolve({ perEntry: [{ workspacePath: paths[0], ok: true }] });
      second.resolve({ perEntry: [{ workspacePath: paths[1], ok: true }] });
      await Promise.all([first.promise, second.promise]);
    });
    await waitFor(() => expect(committed).toHaveBeenCalledWith([paths[1]]));
    expect.soft(committed).toHaveBeenCalledWith([paths[0]]);
    if (action === "remove") {
      expect(
        useWorktreeIntentStagingStore.getState().intentByKey[
          worktreeStagingKeyString(CHAT_STAGING_KEY)
        ],
      ).toBeUndefined();
    }
    if (action === "import")
      expect(mutationMocks.trackWrite).toHaveBeenCalledTimes(2);
  },
);

it.each(["confirm", "dismiss"])(
  "restores the first rejected removal after a second disclosure (%s)",
  async (decision) => {
    teardownMocks.snapshot.mockImplementation(() =>
      shellSnapshot("npm run dev", "sh-1", "chat"),
    );
    const first = Promise.withResolvers<object>();
    const second = Promise.withResolvers<object>();
    mutationMocks.removeBindingFolder
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const committed = vi.fn();
    useWorktreeIntentStagingStore.getState().stageIntent(CHAT_STAGING_KEY, {
      entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
    });
    renderBoundSurface("chat", true, committed, BINDING);
    fireEvent.click(screen.getByRole("button", { name: /^beta/ }));
    fireEvent.click(
      (
        await screen.findAllByRole("button", { name: /^(Move|Remove) alpha/ })
      )[0],
    );
    fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
    await waitFor(() =>
      expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(
      (
        await screen.findAllByRole("button", { name: /^(Move|Remove) beta/ })
      )[0],
    );
    fireEvent.click(
      await screen.findByTestId(
        decision === "confirm"
          ? "teardown-commit-immediate"
          : "teardown-commit-cancel",
      ),
    );
    if (decision === "confirm") {
      await waitFor(() =>
        expect(mutationMocks.removeBindingFolder).toHaveBeenCalledTimes(2),
      );
    }
    await act(async () => {
      first.reject(new Error("alpha failed"));
      second.resolve({});
      await Promise.allSettled([first.promise, second.promise]);
    });
    if (decision === "confirm")
      expect(committed).toHaveBeenCalledWith(["/repo/beta"]);
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(CHAT_STAGING_KEY)
      ]?.entries[0],
    ).toMatchObject({
      workspacePath: "/repo/alpha",
      branch: { name: "feat-a" },
    });
  },
);

it("restores a staged choice when occupied-folder removal fails", async () => {
  teardownMocks.snapshot.mockImplementation((dropped: readonly string[]) =>
    dropped.includes("/repo/alpha")
      ? shellSnapshot("npm run dev", "sh-1", "chat")
      : { holders: [], stopTargets: [] },
  );
  mutationMocks.removeBindingFolder.mockRejectedValueOnce(
    new Error("folder removal failed"),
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
  fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));

  await waitFor(() =>
    expect(toastMocks.reportableErrorToast).toHaveBeenCalled(),
  );
  expect(toastMocks.reportableErrorToast).toHaveBeenCalledTimes(1);
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(CHAT_STAGING_KEY)
    ]?.entries[0],
  ).toMatchObject({ workspacePath: "/repo/alpha", branch: { name: "feat-a" } });
});

it("keeps location selection enabled while the workspace snapshot is loading", async () => {
  seedResolvedBindingMetadata();
  listByPathsMocks.isLoading = true;
  await openChatFolderPopover();
  const triggers = await screen.findAllByTestId("folder-location-trigger");
  expect(triggers.length).toBeGreaterThan(0);
  for (const trigger of triggers) {
    expect(trigger instanceof HTMLButtonElement && trigger.disabled).toBe(
      false,
    );
  }
});

it("stages a location change from the last resolved snapshot while a refresh is pending", async () => {
  seedResolvedBindingMetadata();
  const view = await openChatFolderPopover();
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
      worktreeStagingKeyString(CHAT_STAGING_KEY)
    ]?.entries[0],
  ).toMatchObject({
    workspacePath: "/repo/alpha",
    kind: "worktree",
  });
});

it("discards a staged location draft without a host RPC", async () => {
  seedResolvedBindingMetadata();
  useWorktreeIntentStagingStore.getState().stageIntent(CHAT_STAGING_KEY, {
    entries: [newWorktreeIntent("/repo/alpha", "feat-a")],
  });
  await openChatFolderPopover();
  fireEvent.click(await screen.findByTestId("folder-discard-staged"));
  expect(
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(CHAT_STAGING_KEY)
    ],
  ).toBeUndefined();
  expect(mutationMocks.createWorktree).not.toHaveBeenCalled();
  expect(mutationMocks.removeBindingFolder).not.toHaveBeenCalled();
  expect(screen.queryByTestId("workspace-summary-draft")).toBeNull();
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
        registryState: "awake",
        frozen: false,
        ownerKind: "user",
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

  const onMoveToHost = vi.fn<(hostId: string) => void>();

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
              readOnly: false,
              folderless: false,
              onMoveToHost,
            }}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
  }

  /** Reading the row's accessible facts must not pick it or wake its sandbox. */
  function readHostRowFacts(row: HTMLElement): HTMLElement {
    expect(row.querySelector("details")).toBeNull();
    expect(onMoveToHost).not.toHaveBeenCalled();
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
    onMoveToHost.mockReset();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("shows a bounded host shortlist with management actions outside the results", () => {
    openChip();

    const list = screen.getByRole("listbox", { name: "Hosts" });
    expect(within(list).getAllByRole("option").length).toBeLessThanOrEqual(4);
    expect(
      within(list).getByRole("option", { name: /windows-test-machine/i }),
    ).toBeDefined();
    expect(
      screen.getByRole("combobox", { name: "Search hosts" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Browse all hosts" }),
    ).toBeDefined();
    expect(screen.queryByTestId("host-switcher-in-this-task")).toBeNull();
    expect(screen.queryByTestId("host-switcher-yours")).toBeNull();
    expect(
      screen.queryByTestId("host-switcher-sandboxes-you-started"),
    ).toBeNull();
    expect(
      screen.queryByTestId("settings-host-switcher-option-box-started"),
    ).toBeNull();
    expect(screen.queryByTestId("host-switcher-new-sandbox")).toBeNull();
    expect(
      screen.getByTestId("host-switcher-manage-sandboxes").textContent,
    ).toBe("Manage sandboxes in Settings");
  });

  it("lists the task's agent sandbox with who created it, what idling does, and whose it is", () => {
    openChip();

    const row = screen.getByTestId("settings-host-switcher-option-box-agent");
    expect(screen.getByRole("listbox", { name: "Hosts" }).contains(row)).toBe(
      true,
    );
    expect(row.textContent).toContain("e2e-sbx-agent-1");
    expect(readHostRowFacts(row).textContent).toContain(
      "Personal · Agent sandbox · Awake",
    );
    expect(row.textContent).toContain(
      "created by Planner · suspends after 2 idle min",
    );
    expect(
      screen.queryByTestId("settings-host-switcher-option-box-automations"),
    ).toBeNull();
  });

  it("inspects a task sandbox without choosing it or waking it", () => {
    openChip();

    const infoButton = screen.getByRole("button", {
      name: "Details for e2e-sbx-agent-1",
    });
    expect(infoButton.getAttribute("data-slot")).toBe("host-choice-info");
    fireEvent.click(infoButton);

    const card = document.querySelector('[data-slot="host-choice-card"]');
    expect(card?.textContent).toContain("e2e-sbx-agent-1");
    expect(card?.textContent).toContain("StatusAwake");
    expect(card?.textContent).toContain("$0.12 / hour");
    expect(card?.textContent).toContain("Your credits");
    expect(card?.textContent).not.toContain("box-agent");
    expect(onMoveToHost).not.toHaveBeenCalled();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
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
    expect(screen.getByRole("listbox", { name: "Hosts" }).contains(row)).toBe(
      true,
    );
    expect(readHostRowFacts(row).textContent).toContain(
      "Personal · Agent sandbox · Awake",
    );
    expect(row.textContent).toContain(
      "created by Planner · suspends after 2 idle min",
    );
  });

  it("identifies this computer", () => {
    openChip();

    const computer = screen.getByTestId(
      "settings-host-switcher-option-host-test",
    );
    expect(
      screen.getByRole("option", {
        name: /windows-test-machine.*This computer/,
      }),
    ).toBe(computer);
    expect(within(computer).getByText("windows-test-machine")).toBeDefined();
    expect(readHostRowFacts(computer).textContent).toContain("This computer");
  });

  it("says whose a sandbox is and what it cost today", () => {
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
          keptFilesMillicredits: null,
        },
      ],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 30,
      todayByEnvironment: [],
    };
    openChip();

    fireEvent.change(screen.getByRole("combobox", { name: "Search hosts" }), {
      target: { value: "e2e-sbx-p1" },
    });

    const row = screen.getByTestId("settings-host-switcher-option-box-started");
    expect(readHostRowFacts(row).textContent).toContain(
      "Personal · Sandbox · Awake",
    );
    expect(row.textContent).toContain("$0.03 today");
  });

  it("requests a transfer to the picked host", () => {
    openChip();

    fireEvent.click(
      screen.getByTestId("settings-host-switcher-option-box-agent"),
    );

    expect(onMoveToHost).toHaveBeenCalledWith("box-agent");
  });

  it("says no host of the person's matches, and where the others are", () => {
    openChip();

    fireEvent.change(screen.getByRole("combobox", { name: "Search hosts" }), {
      target: { value: "zzz" },
    });

    expect(screen.getByText("No hosts match.", { exact: true })).toBeDefined();
    expect(screen.getByTestId("host-switcher-manage-sandboxes")).toBeDefined();
    expect(onMoveToHost).not.toHaveBeenCalled();
  });
});

it("keeps the exact worktree branch through an unresolved listing, never for another pick", () => {
  const workspacePath = "/repo/alpha";
  const entry = {
    ...bindingEntry({ workspacePath, isPrimary: true }),
    mode: "worktree" as const,
    worktreePath: "/wt/abc",
    branch: "feature/topic",
  };
  const view = renderBoundSurface("chat", true, null, { entries: [entry] });
  const chip = () =>
    screen.getByTestId("workspace-summary-trigger").textContent;
  expect(chip()).toContain("feature/topic");
  listByPathsMocks.workspaces = [
    {
      ...resolvedSummary(workspacePath),
      worktrees: [],
      mainBranch: null,
      resolvedAt: null,
      isGitRepo: false,
    },
  ];
  view.rerenderSurface();
  expect(chip()).toContain("feature/topic");
  inFlightWorktreeIntent = {
    entries: [
      { kind: "local", workspacePath, isPrimary: true, repoIdentifier: null },
    ],
  };
  view.rerenderSurface();
  expect(chip()).not.toContain("feature/topic");
  inFlightWorktreeIntent = {
    entries: [newWorktreeIntent(workspacePath, "another-branch")],
  };
  view.rerenderSurface();
  expect(chip()).toContain("another-branch");
});
