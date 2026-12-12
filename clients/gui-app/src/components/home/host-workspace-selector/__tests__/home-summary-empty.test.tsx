import type { StagedRunRequest } from "@/lib/sandboxes/staged-sandbox-run";
import { useSyncExternalStore, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ActiveHostWorkspaceControls,
  HostWorkspaceSelector,
} from "../host-workspace-selector";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import type { WorktreeWorkspaceSummaryV15 } from "@traycer/protocol/host/worktree-schemas";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { SandboxConfigurationDefaults } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { ResolvedFolder } from "@/lib/workspace/resolved-folder";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import { useHostClient } from "@/lib/host";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
} from "@/stores/workspace/workspace-folders-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  DEFAULT_WORKTREE_BRANCH_PREFIX,
  useSettingsStore,
} from "@/stores/settings/settings-store";

interface MockSummariesQuery {
  readonly data:
    | {
        readonly workspaces: readonly WorktreeWorkspaceSummaryV15[];
      }
    | undefined;
  readonly isFetching: boolean;
  readonly isPending: boolean;
  readonly isLoading: boolean;
}

interface MockHostClient {
  getActiveHost(): {
    readonly hostId: string;
    readonly label: string;
    readonly kind: "local";
    readonly websocketUrl: string;
    readonly version: string;
    readonly transportDialability: "dialable";
  };
  getActiveHostId(): string;
  getRequestContextUserId(): string;
  // Read at render by `useHostClientFor`, which every host-scoped surface now
  // routes through (`useHostClientForHostId`).
  getRequestContext(): object;
  request(method: string, payload: unknown): Promise<unknown>;
  /**
   * `epic.create` carries an idempotency key, and only the combined entry
   * point expresses one - so a stub that stops at `request` compiles and then
   * fails at RUN time the moment a create is driven through this client.
   */
  requestWithOptions(method: string, payload: unknown): Promise<unknown>;
  onChange(): () => void;
}

function createMockHostClient(
  request: (method: string, payload: unknown) => Promise<unknown>,
  getHostId: () => string,
): MockHostClient {
  return {
    getActiveHost: () => ({
      hostId: getHostId(),
      label: "Home Mac",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-test",
      transportDialability: "dialable",
    }),
    getActiveHostId: getHostId,
    getRequestContextUserId: () => "user-home",
    getRequestContext: () => ({}),
    request,
    requestWithOptions: (method: string, payload: unknown) =>
      request(method, payload),
    onChange: () => () => undefined,
  };
}

const mocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, payload: unknown) => Promise<unknown>>();
  const hostClient: { current: MockHostClient | null } = {
    current: createMockHostClient(request, () => "host-home"),
  };
  const resolvedWorkspace: {
    current: { readonly folders: readonly ResolvedFolder[] };
  } = {
    current: { folders: [] },
  };
  const summariesQuery: { current: MockSummariesQuery } = {
    current: {
      data: { workspaces: [] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    },
  };
  const sandboxCatalogue: { current: SandboxCatalogue | null } = {
    current: null,
  };
  const negotiatedVersion: {
    current: { readonly major: number; readonly minor: number } | null;
  } = { current: null };
  const recentsQuery: {
    current: {
      readonly data: {
        readonly recentWorkspaces: ReadonlyArray<{
          readonly path: string;
          readonly lastOpenedAt: string;
        }>;
      };
    };
  } = { current: { data: { recentWorkspaces: [] } } };
  const effectiveHostListeners = new Set<() => void>();
  return {
    pickAndPrepareFolders: vi.fn(() => Promise.resolve(null)),
    selectHost: vi.fn(),
    listByWorkspacePathsForClient: vi.fn(),
    hostQueries: vi.fn(),
    navigate: vi.fn(),
    request,
    hostClient,
    resolvedWorkspace,
    summariesQuery,
    sandboxCatalogue,
    negotiatedVersion,
    recentsQuery,
    effectiveHostListeners,
  };
});

const GIT_REPO_IDENTIFIER = { owner: "acme", repo: "app" };

const GIT_SUMMARY: WorktreeWorkspaceSummaryV15 = {
  workspacePath: "/workspace/app",
  isGitRepo: true,
  repoIdentifier: GIT_REPO_IDENTIFIER,
  mainBranch: "development",
  worktrees: [
    {
      worktreePath: "/workspace/app",
      branch: "development",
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

const NON_GIT_SUMMARY: WorktreeWorkspaceSummaryV15 = {
  workspacePath: "/workspace/app",
  isGitRepo: false,
  repoIdentifier: null,
  mainBranch: null,
  worktrees: [],
  scripts: null,
  repoBranchPrefix: { status: "absent" },
  resolvedAt: 1,
  presence: "present",
};

const ABSENT_SUMMARY: WorktreeWorkspaceSummaryV15 = {
  workspacePath: "/workspace/app",
  isGitRepo: false,
  repoIdentifier: null,
  mainBranch: null,
  worktrees: [],
  scripts: null,
  repoBranchPrefix: { status: "absent" },
  resolvedAt: 1,
  presence: "absent",
};

// The picker's sandbox staging reads the account and the catalogue; this suite
// stages nothing (`sandboxStaging={null}`) and has no auth runtime.
// The landing's own Open terminal instead is the real `openLandingStagedTerminal`;
// only the staged run it starts is recorded here.
const stagedRuns = vi.hoisted(() => ({
  run: vi.fn<
    (
      surfaceKey: string,
      fresh: boolean,
      request: StagedRunRequest,
    ) => Promise<void>
  >(() => Promise.resolve()),
}));
vi.mock("@/lib/sandboxes/staged-sandbox-run", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/sandboxes/staged-sandbox-run")
  >()),
  runStagedSandbox: (
    surfaceKey: string,
    fresh: boolean,
    request: StagedRunRequest,
  ) => stagedRuns.run(surfaceKey, fresh, request),
}));

// Only an in-epic surface resolves its owner host's client.
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
// The landing surface's pin and key, which a window supplies in the app.
vi.mock(
  "@/hooks/host/use-composer-surface-host-pin",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-composer-surface-host-pin")
    >()),
    useComposerSurfaceHostKey: () => "landing:window-test",
  }),
);

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: mocks.sandboxCatalogue.current ?? undefined,
    isPending: mocks.sandboxCatalogue.current === null,
    isError: false,
  }),
}));
const sandboxDefaultsLookup = vi.hoisted(() =>
  vi.fn((_enabled: boolean, _started: boolean | undefined) => null),
);
const sandboxDefaultsCache = vi.hoisted(() => ({
  byViewer: {} as Record<
    string,
    Record<string, SandboxConfigurationDefaults | undefined>
  >,
  state: "resolved" as "resolved" | "pending",
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => ({
  useSandboxDefaultsLookup: (
    enabled: boolean,
    started: boolean | undefined,
  ) => {
    sandboxDefaultsLookup(enabled, started);
    const viewerId = useAuthStore.getState().contextMetadata?.userId ?? "";
    return (configurationKey: string) => {
      const cached =
        sandboxDefaultsCache.byViewer[viewerId]?.[configurationKey];
      if (cached !== undefined) return cached;
      if (
        enabled &&
        started !== undefined &&
        sandboxDefaultsCache.state === "pending"
      ) {
        return undefined;
      }
      return null;
    };
  },
}));

const PICKER_CATALOGUE = {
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
      shapes: null,
      dockerInGuest: true,
      creatable: true,
      notCreatableReason: null,
      regions: [
        {
          id: "us-east",
          label: "US East",
          fromPriceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
          pricing: null,
        },
      ],
    },
  ],
} satisfies SandboxCatalogue;

vi.mock("@/components/ui/select", () => ({
  Select: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  SelectTrigger: (props: {
    readonly children: ReactNode;
    readonly "aria-label"?: string;
    readonly "data-testid"?: string;
    readonly className?: string;
    readonly disabled?: boolean;
  }) => (
    <button
      type="button"
      aria-label={props["aria-label"]}
      className={props.className}
      data-testid={props["data-testid"]}
      disabled={props.disabled ?? false}
    >
      {props.children}
    </button>
  ),
  SelectValue: (props: { readonly placeholder?: string }) => (
    <span>{props.placeholder ?? ""}</span>
  ),
  SelectContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  SelectItem: (props: {
    readonly children: ReactNode;
    readonly value: string;
  }) => <div data-value={props.value}>{props.children}</div>,
}));

vi.mock("@/lib/host", () => {
  // What the environment status lifecycle and the host chip read, at the real
  // directory's types.
  const reads = {
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
    getLocalHostId: () => null,
  } satisfies Pick<
    HostDirectoryService,
    "findById" | "onChange" | "getLocalHostId"
  >;
  return {
    useHostBinding: () => ({
      directory: {
        selectById: mocks.selectHost,
        refresh: () => undefined,
        ...reads,
      },
    }),
    useHostClient: () => mocks.hostClient.current,
    // The SPINE, a separate export.
    useHostRuntimeClient: () => mocks.hostClient.current,
  };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ state: { location: { pathname: "/" } } }),
}));

vi.mock("@/lib/composer/landing-image-store", () => ({
  onLandingImagesDeleted: vi.fn(),
  sessionImageBytes: () => null,
  getImageBytes: () => Promise.resolve(undefined),
  imageHashKeys: () => Promise.resolve([]),
}));

vi.mock("@/lib/composer/landing-image-gc", () => ({
  markLandingDraftsReady: () => undefined,
  scheduleLandingImageReconcile: () => undefined,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-home",
}));

// Every host-scoped surface resolves its client through this hook now.
// Mocked at that boundary rather than standing up a real
// `<HostRuntimeProvider>`, matching how this suite already fakes the host
// list and the workspace queries.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.hostClient.current,
}));

// The composer's picker resolves `pin ?? effective` now. This
// suite is about workspace/folder handling, not selection derivation, so the
// effective host is mocked at the same boundary as the host list above.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => {
    const getSnapshot = () =>
      mocks.hostClient.current?.getActiveHostId() ?? "host-home";
    const subscribe = (listener: () => void) => {
      mocks.effectiveHostListeners.add(listener);
      return () => mocks.effectiveHostListeners.delete(listener);
    };
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  },
  useDerivedEffectiveHostId: () => {
    const getSnapshot = () =>
      mocks.hostClient.current?.getActiveHostId() ?? "host-home";
    const subscribe = (listener: () => void) => {
      mocks.effectiveHostListeners.add(listener);
      return () => mocks.effectiveHostListeners.delete(listener);
    };
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  },
}));

vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => mocks.negotiatedVersion.current,
}));

vi.mock("@/hooks/workspace/use-workspace-list-recent-workspaces-query", () => ({
  useWorkspaceListRecentWorkspaces: () => mocks.recentsQuery.current,
  recentWorkspacesQueryKey: (hostId: string | null) => [
    "recent-workspaces",
    hostId,
  ],
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "host-home",
        label: "Home Mac",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "0.0.0-test",
        transportDialability: "dialable",
      },
    ],
  }),
}));

// This suite is about the composer's workspace/folder handling, not the host
// list, so it mocks `useHostOptions` at the boundary (the same pattern panel
// suites use for `useHostScope`) rather than standing up the six hooks it
// composes.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          hostScopeOptionFixture({ hostId: "host-home", name: "Home Mac" }),
        ],
        activeHostId: "host-home",
      }),
  };
});

// `HostSection`'s embedded `HostSwitcher` ends its list with "Manage
// hosts…", which calls this instead of navigating a real router. This suite
// never opens that list, so a no-op stub is enough - standing up a
// `RouterProvider` would pull the whole route tree in for a control this
// suite never exercises.
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));

vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => mocks.resolvedWorkspace.current,
}));

vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePaths: () => ({
    data: { workspaces: [] },
    isFetching: false,
  }),
  useWorktreeListByWorkspacePathsForClient: (
    client: unknown,
    args: {
      readonly workspacePaths: readonly string[];
      readonly enabled: boolean;
    },
  ) => {
    mocks.listByWorkspacePathsForClient(client, args);
    return mocks.summariesQuery.current;
  },
}));

vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: (args: unknown) => {
    mocks.hostQueries(args);
    return [];
  },
  // The composer's sandbox defaults, combined by environment: none read yet.
  useHostQueriesWithResponseMap: () => new Map(),
}));

vi.mock("@/hooks/workspace/use-workspace-folder-actions", () => ({
  preparedWorkspaceFolderToWorkspaceFolderInfo: (
    folder: {
      readonly workspacePath: string;
      readonly workspaceName: string;
      readonly repoIdentifier: unknown;
    },
    hostId: string | null,
  ) => ({
    path: folder.workspacePath,
    name: folder.workspaceName,
    repoIdentifier: folder.repoIdentifier,
    hostId,
  }),
  useWorkspaceFolderActions: () => ({
    pickAndPrepareFolders: mocks.pickAndPrepareFolders,
  }),
  useWorkspaceFolderActionsForClient: () => ({
    pickAndPrepareFolders: mocks.pickAndPrepareFolders,
  }),
}));

// Deterministic auto-default branch names so next-use prefix assertions can
// pin exact composed values instead of matching a random friendly slug.
vi.mock("@/lib/worktree/random-friendly-name", () => ({
  pickFriendlyBranchSuffix: () => "swift-otter",
}));

function renderControl(layout: "inline" | "stacked") {
  return renderControlWithDisabled(layout, false);
}

function renderControlWithDisabled(
  layout: "inline" | "stacked",
  disabled: boolean,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ActiveHostWorkspaceControls
          sandboxStaging={null}
          disabled={disabled}
          stagingKey={{
            surface: "landing",
            hostId: "host-home",
            draftId: null,
          }}
          workspaceSeed={null}
          seedIntent={null}
          seedIntentOverride={null}
          layout={layout}
          hostScope={{ kind: "active" }}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

const WORKSPACE_ROW_HOST_TEST_ID = "composer-workspace-row-host";
// Either side of the composer's 512px narrow breakpoint.
const NARROW_ROW_WIDTH = 390;
const WIDE_ROW_WIDTH = 720;

/**
 * Mounts the controls inside the composer's real workspace row and gives that
 * row a measured width, so the narrow read comes from the row's own observer
 * rather than a hand-set provider. jsdom measures every element at 0px, which
 * would otherwise make every row narrow.
 */
function renderControlInWorkspaceRow(rowWidth: number): QueryClient {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function measure(this: HTMLElement): DOMRect {
      if (this.parentElement?.dataset.testid === WORKSPACE_ROW_HOST_TEST_ID) {
        return new DOMRect(0, 0, rowWidth, 28);
      }
      return new DOMRect(0, 0, 0, 0);
    },
  );
  const rowHost = document.createElement("div");
  rowHost.dataset.testid = WORKSPACE_ROW_HOST_TEST_ID;
  document.body.appendChild(rowHost);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ComposerWorkspaceRow
          workspaceControls={
            <ActiveHostWorkspaceControls
              sandboxStaging={null}
              disabled={false}
              stagingKey={{
                surface: "landing",
                hostId: "host-home",
                draftId: null,
              }}
              workspaceSeed={null}
              seedIntent={null}
              seedIntentOverride={null}
              layout="inline"
              hostScope={{ kind: "active" }}
            />
          }
        />
      </TooltipProvider>
    </QueryClientProvider>,
    { container: rowHost },
  );
  return queryClient;
}

function seedOneRecentWorkspace(): void {
  mocks.negotiatedVersion.current = { major: 1, minor: 2 };
  mocks.recentsQuery.current = {
    data: {
      recentWorkspaces: [
        { path: "/workspace/recent", lastOpenedAt: "2026-08-18T00:00:00.000Z" },
      ],
    },
  };
}

/** The composer's resolved placement, pointed at the mocked host. */
function useTestPlacementTarget(): LandingPlacementTarget {
  return {
    resolvedHostId: "host-home",
    client: useHostClient(),
    hostLabel: "Home Mac",
    isPinned: false,
    namedHostDead: false,
  };
}

function DelayedBranchValidationHarness() {
  const actions = useLandingComposerActions(useTestPlacementTarget());
  return (
    <>
      <ActiveHostWorkspaceControls
        sandboxStaging={null}
        disabled={false}
        stagingKey={{ surface: "landing", hostId: "host-home", draftId: null }}
        workspaceSeed={null}
        seedIntent={null}
        seedIntentOverride={null}
        layout="stacked"
        hostScope={{ kind: "active" }}
      />
      <button
        type="button"
        onClick={() => {
          actions.submit({
            draftId: null,
            editor: editorHandleForPrompt("Investigate the worktree race"),
            slashCatalog: null,
            owner: null,
            settled: null,
            toolbar: {
              ultracode: false,
              selection: {
                harnessId: "codex",
                modelSlug: "gpt-5-codex",
                profileId: null,
              },
              reasoning: "high",
              serviceTier: "",
              permission: "supervised",
              accountChosen: false,
              profileIdForHistory: undefined,
            },
          });
        }}
      >
        Create task
      </button>
    </>
  );
}

function renderDelayedBranchValidationHarness(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "worktree.listByWorkspacePaths">(
      "host-home",
      "worktree.listByWorkspacePaths",
      {
        workspacePaths: [GIT_SUMMARY.workspacePath],
        scriptRefs: [],
        forceRefresh: false,
      },
    ),
    { workspaces: [GIT_SUMMARY], scriptsAtRefs: [] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <DelayedBranchValidationHarness />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

function seedActiveWorkspaceForRecentTest(workspacePath: string): void {
  mocks.negotiatedVersion.current = { major: 1, minor: 2 };
  mocks.resolvedWorkspace.current = {
    folders: [{ kind: "local-only", path: workspacePath, name: "app" }],
  };
  mocks.summariesQuery.current = {
    data: { workspaces: [{ ...NON_GIT_SUMMARY, workspacePath }] },
    isFetching: false,
    isPending: false,
    isLoading: false,
  };
  useWorkspaceFoldersStore.getState().addResolvedFolders("host-home", [
    {
      path: workspacePath,
      name: "app",
      repoIdentifier: null,
      hostId: "host-home",
    },
  ]);
}

function mockRecentRequests(recordRecent: () => Promise<unknown>): void {
  mocks.request.mockImplementation((_method, payload) => {
    if (
      typeof payload === "object" &&
      payload !== null &&
      "operation" in payload
    ) {
      if (payload.operation === "recordRecentWorkspace") {
        return recordRecent();
      }
      if (payload.operation === "listRecentWorkspaces") {
        return Promise.resolve({
          operation: "listRecentWorkspaces",
          folders: [],
          repoIdentifiers: [],
          homeDir: null,
          validation: null,
          recentWorkspaces: [],
        });
      }
    }
    return Promise.resolve({ roomInfo: null });
  });
}

const RECORD_RESPONSE_FIELDS = {
  operation: "recordRecentWorkspace",
  folders: [],
  repoIdentifiers: [],
  homeDir: null,
  recentWorkspaces: null,
};

function successfulRecentRecordResponse(): unknown {
  return { ...RECORD_RESPONSE_FIELDS, validation: { ok: true } };
}

describe("landing workspace summary empty state", () => {
  beforeEach(() => {
    sandboxDefaultsLookup.mockClear();
    sandboxDefaultsCache.byViewer = {};
    sandboxDefaultsCache.state = "resolved";
    useStagedSandboxStore.setState({ bySurface: {} });
    useSurfaceHostSelectionStore.setState({ selections: {} });
    mocks.sandboxCatalogue.current = null;
    // The submit this suite drives is an epic create, admitted for a session
    // holding a cloud verdict (an unverified one needs the host's local-first
    // line, which this suite does not model).
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-landing", userName: "U", email: "u@example.com" },
        { userId: "user-landing", username: "U" },
        [],
      );
    window.localStorage.clear();
    mocks.pickAndPrepareFolders.mockClear();
    mocks.selectHost.mockClear();
    mocks.listByWorkspacePathsForClient.mockClear();
    mocks.hostQueries.mockClear();
    mocks.navigate.mockClear();
    mocks.request.mockReset();
    mocks.request.mockResolvedValue({ roomInfo: null });
    mocks.hostClient.current = createMockHostClient(
      mocks.request,
      () => "host-home",
    );
    mocks.resolvedWorkspace.current = { folders: [] };
    mocks.summariesQuery.current = {
      data: { workspaces: [] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };
    mocks.negotiatedVersion.current = null;
    mocks.recentsQuery.current = { data: { recentWorkspaces: [] } };
    useInitialChatHandoffStore.getState().resetForTests();
    useComposerRunSettingsStore.getState().resetForTests();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
    useWorkspaceFoldersStore.setState({ byHost: {} });
    useWorktreeIntentMemoryStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useSettingsStore.setState({
      worktreeBranchPrefix: DEFAULT_WORKTREE_BRANCH_PREFIX,
    });
  });

  it("does not start defaults reads when the landing picker opens before its deferred frame", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <HostWorkspaceSelector
            surface={{ kind: "home", draftId: null }}
            disabled={false}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(sandboxDefaultsLookup).toHaveBeenLastCalledWith(true, false);
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    expect(screen.queryByTestId("settings-host-switcher-list")).not.toBeNull();
    expect(sandboxDefaultsLookup).toHaveBeenLastCalledWith(true, false);
    fireEvent.keyDown(document, {
      key: "Escape",
    });
    expect(sandboxDefaultsLookup).toHaveBeenLastCalledWith(true, false);
  });

  it("keeps an unresolved New sandbox unselectable until deferred defaults resolve", () => {
    sandboxDefaultsCache.state = "pending";
    mocks.sandboxCatalogue.current = PICKER_CATALOGUE;
    const frameCallbacks: FrameRequestCallback[] = [];
    const requestFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frameCallbacks.push(callback);
        return frameCallbacks.length;
      });
    const cancelFrame = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => undefined);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const tree = () => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <HostWorkspaceSelector
            surface={{ kind: "home", draftId: null }}
            disabled={false}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    const beforeReads = () =>
      sandboxDefaultsLookup.mock.calls.some(
        ([enabled, started]) => enabled && started !== false,
      );

    expect(beforeReads()).toBe(false);
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    const row = screen.getByTestId("host-switcher-new-sandbox-personal");
    const gear = screen.getByTestId("host-switcher-new-sandbox-gear-personal");
    expect(row.textContent).toContain("Loading sizes and regions…");
    expect((gear as HTMLButtonElement).disabled).toBe(true);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(beforeReads()).toBe(false);

    fireEvent.click(row);
    fireEvent.click(gear);
    expect(readStagedSandbox("landing:window-test")).toBeNull();
    expect(screen.queryByTestId("sandbox-shape-sheet")).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
    expect(beforeReads()).toBe(false);

    const flushFrame = (): void => {
      const callbacks = frameCallbacks.splice(0);
      expect(callbacks.length).toBeGreaterThan(0);
      act(() => {
        callbacks.forEach((callback) => callback(0));
      });
    };
    flushFrame();
    expect(beforeReads()).toBe(false);
    flushFrame();
    expect(
      sandboxDefaultsLookup.mock.calls.some(
        ([enabled, started]) => enabled && started === true,
      ),
    ).toBe(true);
    if (screen.queryByTestId("host-switcher-new-sandbox-personal") === null) {
      fireEvent.click(screen.getByTestId("settings-host-switcher"));
    }
    expect(
      screen.getByTestId("host-switcher-new-sandbox-personal").textContent,
    ).toContain("Loading sizes and regions…");

    sandboxDefaultsCache.state = "resolved";
    sandboxDefaultsCache.byViewer["user-landing"] = {
      personal: {
        os: "linux",
        cpus: 4,
        memoryMb: 8192,
        diskMb: 20480,
        idleMinutes: 45,
        restingMinutes: 10_080,
      },
    };
    view.rerender(tree());

    const resolvedRow = screen.getByTestId(
      "host-switcher-new-sandbox-personal",
    );
    expect(resolvedRow.textContent).toContain("Linux · 4 vCPU · 8 GB");
    expect(readStagedSandbox("landing:window-test")).toBeNull();

    fireEvent.click(resolvedRow);
    expect(readStagedSandbox("landing:window-test")?.target).toMatchObject({
      kind: "new",
      shape: { cpus: 4, memoryMb: 8192 },
    });

    requestFrame.mockRestore();
    cancelFrame.mockRestore();
  });

  it.each([
    {
      state: "viewer-cached defaults",
      defaults: {
        os: "linux",
        cpus: 4,
        memoryMb: 8192,
        diskMb: 20480,
        idleMinutes: 45,
        restingMinutes: 10_080,
      } satisfies SandboxConfigurationDefaults,
      expectedShape: "Linux · 4 vCPU · 8 GB",
    },
    {
      state: "resolved unset defaults",
      defaults: null,
      expectedShape: "Linux · 2 vCPU · 4 GB",
    },
    {
      state: "resolved failed defaults",
      defaults: null,
      expectedShape: "Linux · 2 vCPU · 4 GB",
    },
  ])(
    "shows the $state shape on the picker's first open render",
    ({ defaults, expectedShape }) => {
      mocks.sandboxCatalogue.current = PICKER_CATALOGUE;
      sandboxDefaultsCache.state = "resolved";
      if (defaults !== null) {
        sandboxDefaultsCache.byViewer["user-landing"] = {
          personal: defaults,
        };
        // A different viewer's cache must not supply this picker's shape.
        sandboxDefaultsCache.byViewer["another-viewer"] = {
          personal: {
            ...defaults,
            cpus: 8,
            memoryMb: 16_384,
          },
        };
      }

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <HostWorkspaceSelector
              surface={{ kind: "home", draftId: null }}
              disabled={false}
            />
          </TooltipProvider>
        </QueryClientProvider>,
      );

      expect(sandboxDefaultsLookup).toHaveBeenLastCalledWith(true, false);
      fireEvent.click(screen.getByTestId("settings-host-switcher"));

      const row = screen.getByTestId("host-switcher-new-sandbox-personal");
      expect(sandboxDefaultsLookup).toHaveBeenLastCalledWith(true, false);
      expect(row.textContent).toContain(expectedShape);
      expect(screen.getByTestId("settings-host-switcher-list")).toBeTruthy();
    },
  );

  afterEach(() => {
    cleanup();
    useStagedSandboxStore.setState({ bySurface: {} });
    useSurfaceHostSelectionStore.setState({ selections: {} });
    useAuthStore.getState().setSignedOut();
    useInitialChatHandoffStore.getState().resetForTests();
    useComposerRunSettingsStore.getState().resetForTests();
    draftRuntimeRegistry.resetForTesting();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
    useWorkspaceFoldersStore.setState({ byHost: {} });
    useWorktreeIntentMemoryStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useSettingsStore.setState({
      worktreeBranchPrefix: DEFAULT_WORKTREE_BRANCH_PREFIX,
    });
    window.localStorage.clear();
  });

  it("shows Add folder directly instead of a no-folder summary trigger", () => {
    const queryClient = renderControl("inline");

    expect(screen.getByTestId("home-workspace-summary-control")).toBeTruthy();
    const hostTrigger = screen.getByRole("button", { name: /^Host:/ });
    expect(hostTrigger.className).toContain("h-auto");
    expect(hostTrigger.className).toContain("hover:bg-foreground/5");
    expect(screen.queryByTestId("workspace-summary-trigger")).toBeNull();
    expect(screen.getByTestId("folder-add").textContent).toContain(
      "Add folder",
    );

    fireEvent.click(screen.getByTestId("folder-add"));
    expect(mocks.pickAndPrepareFolders).toHaveBeenCalledTimes(1);

    queryClient.clear();
  });

  it("reads Empty sandbox in the workspace slot while a sandbox is staged, keeping the host picker mounted", () => {
    const surfaceKey = "landing:window-test";
    const stageSandbox = () =>
      useStagedSandboxStore.getState().stage(surfaceKey, {
        kind: "new",
        configuration: { kind: "personal" },
        shape: {
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: 10_080,
        },
        name: "",
        wakeString: null,
      });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ActiveHostWorkspaceControls
            sandboxStaging={{
              surfaceKey,
              task: null,
              openTerminalInstead: null,
            }}
            disabled={false}
            stagingKey={{
              surface: "landing",
              hostId: "host-home",
              draftId: null,
            }}
            workspaceSeed={null}
            seedIntent={null}
            seedIntentOverride={null}
            layout="inline"
            hostScope={{ kind: "active" }}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const hostTrigger = screen.getByRole("button", { name: /^Host:/ });

    act(() => {
      stageSandbox();
    });

    expect(
      screen.getByTestId("workspace-summary-empty-sandbox").textContent,
    ).toBe("Empty sandbox");
    expect(screen.queryByTestId("folder-add")).toBeNull();
    // The picker that staged is the same element: its focus is not lost.
    expect(screen.getByRole("button", { name: /^Host:/ })).toBe(hostTrigger);

    useStagedSandboxStore.setState({ bySurface: {} });
    queryClient.clear();
  });

  it("offers Open terminal instead beside the staged block, and runs the surface's terminal when pressed", () => {
    const surfaceKey = "landing:window-test";
    const openTerminalInstead = vi.fn<() => void>();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ActiveHostWorkspaceControls
            sandboxStaging={{ surfaceKey, task: null, openTerminalInstead }}
            disabled={false}
            stagingKey={{
              surface: "landing",
              hostId: "host-home",
              draftId: null,
            }}
            workspaceSeed={null}
            seedIntent={null}
            seedIntentOverride={null}
            layout="inline"
            hostScope={{ kind: "active" }}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.queryByTestId("consequences-open-terminal-instead"),
    ).toBeNull();

    act(() => {
      useStagedSandboxStore.getState().stage(surfaceKey, {
        kind: "new",
        configuration: { kind: "personal" },
        shape: {
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: 10_080,
        },
        name: "",
        wakeString: null,
      });
    });

    fireEvent.click(screen.getByTestId("consequences-open-terminal-instead"));
    expect(openTerminalInstead).toHaveBeenCalledTimes(1);

    useStagedSandboxStore.setState({ bySurface: {} });
    queryClient.clear();
  });

  it("takes the landing's Open terminal instead as the stage's first action: the staged run starts for a terminal, nothing is created on this host", () => {
    stagedRuns.run.mockClear();
    const surfaceKey = "landing:window-test";
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <HostWorkspaceSelector
            surface={{ kind: "home", draftId: null }}
            disabled={false}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    act(() => {
      useStagedSandboxStore.getState().stage(surfaceKey, {
        kind: "new",
        configuration: { kind: "personal" },
        shape: {
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: 10_080,
        },
        name: "",
        wakeString: null,
      });
    });

    fireEvent.click(screen.getByTestId("consequences-open-terminal-instead"));

    expect(stagedRuns.run).toHaveBeenCalledTimes(1);
    expect(stagedRuns.run).toHaveBeenCalledWith(surfaceKey, true, {
      taskId: null,
      resume: false,
    });
    expect(readStagedSandbox(surfaceKey)?.openTerminal).toBe(true);
    // Not opened here: the terminal waits for the sandbox to be awake.
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();

    useStagedSandboxStore.setState({ bySurface: {} });
    queryClient.clear();
  });

  it("renders no Belongs to chip beside the host picker for a person in teams", () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-landing", userName: "U", email: "u@example.com" },
        { userId: "user-landing", username: "U" },
        [{ teamId: "t1", slug: "acme", avatarUrl: null }],
      );

    const queryClient = renderControl("inline");

    expect(screen.getByRole("button", { name: /^Host:/ })).toBeTruthy();
    expect(screen.queryByTestId("landing-owner-chip")).toBeNull();
    queryClient.clear();
  });

  describe("inside a narrow composer workspace row", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("folds the Add folder word into its icon and keeps the name on hover", async () => {
      const queryClient = renderControlInWorkspaceRow(NARROW_ROW_WIDTH);

      const addFolder = screen.getByRole("button", { name: "Add folder" });
      expect(addFolder).toBe(screen.getByTestId("folder-add"));
      expect(screen.queryByText("Add folder")).toBeNull();
      expect(addFolder.querySelector("svg")).not.toBeNull();

      fireEvent.focus(addFolder);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        "Add folder",
      );

      fireEvent.click(addFolder);
      expect(mocks.pickAndPrepareFolders).toHaveBeenCalledTimes(1);
      queryClient.clear();
    });

    it("keeps the Add folder word when the row is wide", () => {
      const queryClient = renderControlInWorkspaceRow(WIDE_ROW_WIDTH);

      const addFolder = screen.getByTestId("folder-add");
      expect(addFolder.textContent).toContain("Add folder");
      expect(addFolder.hasAttribute("aria-label")).toBe(false);
      queryClient.clear();
    });

    it("folds the recent-folders trigger too, but not the picker's own Add folder row", async () => {
      seedOneRecentWorkspace();
      const queryClient = renderControlInWorkspaceRow(NARROW_ROW_WIDTH);

      const trigger = screen.getByRole("button", { name: "Add folder" });
      expect(trigger).toBe(screen.getByTestId("folder-add"));
      expect(trigger.textContent).toBe("");
      expect(trigger.querySelector("svg")).not.toBeNull();

      fireEvent.focus(trigger);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        "Add folder",
      );

      fireEvent.click(trigger);
      const popover = await screen.findByTestId("home-workspace-rows-popover");
      expect(within(popover).getByTestId("folder-add").textContent).toContain(
        "Add folder",
      );
      queryClient.clear();
    });

    it("keeps the recent-folders trigger's word when the row is wide", () => {
      seedOneRecentWorkspace();
      const queryClient = renderControlInWorkspaceRow(WIDE_ROW_WIDTH);

      const trigger = screen.getByTestId("folder-add");
      expect(trigger.textContent).toContain("Add folder");
      expect(trigger.hasAttribute("aria-label")).toBe(false);
      queryClient.clear();
    });
  });

  it("keeps a folder active when moving it to Recent fails", async () => {
    const workspacePath = "/workspace/app";
    seedActiveWorkspaceForRecentTest(workspacePath);
    mockRecentRequests(() => Promise.reject(new Error("host unavailable")));

    const queryClient = renderControl("inline");
    fireEvent.click(screen.getByTestId("workspace-summary-trigger"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Move app to Recent" }),
    );

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        "workspace.prepareFolders",
        expect.objectContaining({
          operation: "recordRecentWorkspace",
          path: workspacePath,
        }),
      );
    });
    expect(
      selectWorkspaceFoldersBucket(
        useWorkspaceFoldersStore.getState(),
        "host-home",
      ).folders,
    ).toEqual([workspacePath]);

    queryClient.clear();
  });

  it("removes a folder the selected host does not have without recording it in that host's Recent", async () => {
    const workspacePath = "/workspace/app";
    seedActiveWorkspaceForRecentTest(workspacePath);
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: workspacePath,
          name: "app",
          repoIdentifier: null,
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: { workspaces: [{ ...ABSENT_SUMMARY, workspacePath }] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };
    mockRecentRequests(() => Promise.resolve(successfulRecentRecordResponse()));

    const queryClient = renderControl("inline");
    fireEvent.click(screen.getByTestId("workspace-summary-trigger"));
    fireEvent.click(await screen.findByRole("button", { name: "Remove app" }));

    expect(
      selectWorkspaceFoldersBucket(
        useWorkspaceFoldersStore.getState(),
        "host-home",
      ).folders,
    ).toEqual([]);
    expect(mocks.request).not.toHaveBeenCalledWith(
      "workspace.prepareFolders",
      expect.objectContaining({ operation: "recordRecentWorkspace" }),
    );

    queryClient.clear();
  });

  it("removes a local folder the host returned no summary for without recording it in Recent", async () => {
    const workspacePath = "/workspace/app";
    seedActiveWorkspaceForRecentTest(workspacePath);
    mocks.summariesQuery.current = {
      data: { workspaces: [] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };
    mockRecentRequests(() => Promise.resolve(successfulRecentRecordResponse()));

    const queryClient = renderControl("inline");
    fireEvent.click(screen.getByTestId("workspace-summary-trigger"));
    fireEvent.click(await screen.findByRole("button", { name: "Remove app" }));

    expect(
      selectWorkspaceFoldersBucket(
        useWorkspaceFoldersStore.getState(),
        "host-home",
      ).folders,
    ).toEqual([]);
    expect(mocks.request).not.toHaveBeenCalledWith(
      "workspace.prepareFolders",
      expect.objectContaining({ operation: "recordRecentWorkspace" }),
    );

    queryClient.clear();
  });

  it("removes a folder the host refused to record without counting a move to Recent", async () => {
    const workspacePath = "/workspace/app";
    seedActiveWorkspaceForRecentTest(workspacePath);
    mockRecentRequests(() =>
      Promise.resolve({
        ...RECORD_RESPONSE_FIELDS,
        validation: { ok: false, reason: "NOT_FOUND" },
      }),
    );
    const track = vi.spyOn(Analytics.getInstance(), "track");

    const queryClient = renderControl("inline");
    fireEvent.click(screen.getByTestId("workspace-summary-trigger"));
    fireEvent.click(await screen.findByTestId("folder-remove"));

    await waitFor(() => {
      expect(
        selectWorkspaceFoldersBucket(
          useWorkspaceFoldersStore.getState(),
          "host-home",
        ).folders,
      ).toEqual([]);
    });
    expect(track).not.toHaveBeenCalledWith(
      AnalyticsEvent.WorkspaceMovedToRecent,
      expect.anything(),
    );

    queryClient.clear();
  });

  it("disables Move to Recent during its record RPC and ignores a second click", async () => {
    const workspacePath = "/workspace/app";
    seedActiveWorkspaceForRecentTest(workspacePath);
    let resolveRecord: (value: unknown) => void = () => undefined;
    const recordResponse = new Promise<unknown>((resolve) => {
      resolveRecord = resolve;
    });
    mockRecentRequests(() => recordResponse);

    const queryClient = renderControl("inline");
    fireEvent.click(screen.getByTestId("workspace-summary-trigger"));
    const remove = await screen.findByTestId("folder-remove");
    fireEvent.click(remove);

    await waitFor(() => {
      expect(remove instanceof HTMLButtonElement && remove.disabled).toBe(true);
    });
    fireEvent.click(remove);
    expect(
      mocks.request.mock.calls.filter(
        ([, payload]) =>
          typeof payload === "object" &&
          payload !== null &&
          "operation" in payload &&
          payload.operation === "recordRecentWorkspace",
      ),
    ).toHaveLength(1);

    resolveRecord(successfulRecentRecordResponse());
    await waitFor(() => {
      expect(
        selectWorkspaceFoldersBucket(
          useWorkspaceFoldersStore.getState(),
          "host-home",
        ).folders,
      ).toEqual([]);
    });
    queryClient.clear();
  });

  it("keeps the active folder when the host changes during Move to Recent", async () => {
    const workspacePath = "/workspace/app";
    let hostId = "host-home";
    mocks.hostClient.current = createMockHostClient(
      mocks.request,
      () => hostId,
    );
    seedActiveWorkspaceForRecentTest(workspacePath);
    let resolveRecord: (value: unknown) => void = () => undefined;
    const recordResponse = new Promise<unknown>((resolve) => {
      resolveRecord = resolve;
    });
    mockRecentRequests(() => recordResponse);

    const queryClient = renderControl("inline");
    fireEvent.click(screen.getByTestId("workspace-summary-trigger"));
    const remove = await screen.findByTestId("folder-remove");
    fireEvent.click(remove);
    await waitFor(() => {
      expect(
        mocks.request.mock.calls.some(
          ([, payload]) =>
            typeof payload === "object" &&
            payload !== null &&
            "operation" in payload &&
            payload.operation === "recordRecentWorkspace",
        ),
      ).toBe(true);
    });

    act(() => {
      hostId = "host-other";
      for (const listener of mocks.effectiveHostListeners) listener();
    });
    resolveRecord(successfulRecentRecordResponse());
    await act(async () => {
      await recordResponse;
    });
    await waitFor(() => {
      expect(remove instanceof HTMLButtonElement && remove.disabled).toBe(
        false,
      );
    });

    expect(
      selectWorkspaceFoldersBucket(
        useWorkspaceFoldersStore.getState(),
        "host-home",
      ).folders,
    ).toEqual([workspacePath]);
    queryClient.clear();
  });

  it("restores a stale alias when canonical cleanup fails", async () => {
    const recentPath = "/alias/app";
    const canonicalPath = "/workspace/app";
    let rejectForget: (error: Error) => void = () => undefined;
    const forgetResponse = new Promise<unknown>((_resolve, reject) => {
      rejectForget = reject;
    });
    mocks.negotiatedVersion.current = { major: 1, minor: 2 };
    mocks.recentsQuery.current = {
      data: {
        recentWorkspaces: [
          {
            path: recentPath,
            lastOpenedAt: "2026-08-18T00:00:00.000Z",
          },
        ],
      },
    };
    mocks.request.mockImplementation((_method, payload) => {
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("operation" in payload)
      ) {
        return Promise.resolve({ roomInfo: null });
      }
      if (payload.operation === "listRecentWorkspaces") {
        return Promise.resolve({
          operation: "listRecentWorkspaces",
          folders: [],
          repoIdentifiers: [],
          homeDir: null,
          validation: null,
          recentWorkspaces: [
            {
              path: recentPath,
              lastOpenedAt: "2026-08-18T00:00:00.000Z",
            },
          ],
        });
      }
      if (payload.operation === "prepare") {
        return Promise.resolve({
          operation: "prepare",
          folders: [
            {
              workspacePath: canonicalPath,
              workspaceName: "app",
              repoIdentifier: null,
            },
          ],
          repoIdentifiers: [],
          homeDir: null,
          validation: null,
          recentWorkspaces: null,
        });
      }
      if (payload.operation === "forgetRecentWorkspace") {
        return forgetResponse;
      }
      return Promise.resolve({
        operation: payload.operation,
        folders: [],
        repoIdentifiers: [],
        homeDir: null,
        validation: { ok: true },
        recentWorkspaces: null,
      });
    });

    const queryClient = renderControl("inline");
    fireEvent.click(screen.getByTestId("folder-add"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add app to context" }),
    );

    await waitFor(() => {
      expect(
        mocks.request.mock.calls.some(
          ([, payload]) =>
            typeof payload === "object" &&
            payload !== null &&
            "operation" in payload &&
            payload.operation === "forgetRecentWorkspace" &&
            "path" in payload &&
            payload.path === recentPath,
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Add app to context" }),
      ).toBeNull();
    });
    await act(async () => {
      rejectForget(new Error("host unavailable"));
      await forgetResponse.catch(() => undefined);
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Recent folders, 1" }),
    );
    expect(
      await screen.findByRole("button", { name: "Add app to context" }),
    ).toBeTruthy();
    expect(
      selectWorkspaceFoldersBucket(
        useWorkspaceFoldersStore.getState(),
        "host-home",
      ).folders,
    ).toEqual([canonicalPath]);
    queryClient.clear();
  });

  it("queries disk metadata for unresolved folders and renders them usable when git exists", () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: { workspaces: [GIT_SUMMARY] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };

    const queryClient = renderControl("stacked");

    expect(mocks.listByWorkspacePathsForClient).toHaveBeenCalledWith(
      expect.anything(),
      { workspacePaths: ["/workspace/app"], enabled: true },
    );
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.getByTestId("folder-location-trigger").textContent).toContain(
      "New worktree",
    );

    queryClient.clear();
  });

  it("renders unresolved folders with non-git disk metadata as local-only folders", async () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: { workspaces: [NON_GIT_SUMMARY] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };

    const queryClient = renderControl("stacked");
    const trigger = screen.getByTestId("folder-location-trigger");

    expect(screen.queryByTestId("folder-row-not-available")).toBeNull();
    expect(screen.queryByTestId("folder-row-locate")).toBeNull();
    expect(trigger.textContent).toContain("Local");
    expect(trigger.getAttribute("aria-disabled")).toBe("true");

    fireEvent.focus(trigger);
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Worktrees require a Git repository",
    );

    queryClient.clear();
  });

  it("renders absent presence as not-available with Locate, not the non-git tooltip", () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: { workspaces: [ABSENT_SUMMARY] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };

    const queryClient = renderControl("stacked");

    expect(
      screen.getByTestId("folder-row-not-available").textContent,
    ).toContain("Not available on");
    expect(screen.getByTestId("folder-row-locate").textContent).toContain(
      "Locate on this host",
    );
    expect(screen.queryByTestId("folder-location-trigger")).toBeNull();

    queryClient.clear();
  });

  it("withholds Locate on an absent folder while the workspace row is disabled", () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: { workspaces: [ABSENT_SUMMARY] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };

    const queryClient = renderControlWithDisabled("stacked", true);

    expect(
      screen.getByTestId("folder-row-not-available").textContent,
    ).toContain("Not available on");
    expect(screen.queryByTestId("folder-row-locate")).toBeNull();

    queryClient.clear();
  });

  it("keeps {presence:absent, resolvedAt:null} pending, not definitive not-available", () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: {
        workspaces: [
          {
            ...ABSENT_SUMMARY,
            resolvedAt: null,
          },
        ],
      },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };

    const queryClient = renderControl("stacked");

    // Wire cross-field: absence without a resolve time is not a verdict.
    expect(screen.queryByTestId("folder-row-not-available")).toBeNull();
    expect(screen.getByTestId("folder-row-loading")).toBeTruthy();

    queryClient.clear();
  });

  it("shows loading while unresolved folder disk metadata is still pending", () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: undefined,
      isFetching: true,
      isPending: true,
      isLoading: true,
    };

    const queryClient = renderControl("stacked");

    expect(screen.getByTestId("folder-row-loading").textContent).toContain(
      "Loading folder metadata",
    );
    expect(screen.queryByText("Unavailable")).toBeNull();

    queryClient.clear();
  });

  it("keeps create and import affordances disabled while a schema-safe row is unresolved", () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "resolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: {
        workspaces: [{ ...GIT_SUMMARY, resolvedAt: null }],
      },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };

    const queryClient = renderControl("stacked");

    expect(screen.getByTestId("folder-row-loading").textContent).toContain(
      "Loading folder metadata",
    );
    const location = screen.getByTestId("folder-location-trigger");
    expect(location.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByTestId("folder-location-local")).toBeNull();
    expect(screen.queryByTestId("folder-location-worktree")).toBeNull();

    queryClient.clear();
  });

  it("submits the displayed New worktree intent while remembered-branch validation is delayed", async () => {
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "resolved",
          path: GIT_SUMMARY.workspacePath,
          name: "app",
          repoIdentifier: GIT_REPO_IDENTIFIER,
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: { workspaces: [GIT_SUMMARY] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };
    useWorkspaceFoldersStore.setState({
      byHost: {
        "host-home": {
          folders: [GIT_SUMMARY.workspacePath],
          folderInfoByPath: {
            [GIT_SUMMARY.workspacePath]: {
              path: GIT_SUMMARY.workspacePath,
              name: "app",
              repoIdentifier: GIT_SUMMARY.repoIdentifier,
              hostId: "host-home",
            },
          },
          primaryPath: GIT_SUMMARY.workspacePath,
        },
      },
    });
    useWorktreeIntentMemoryStore.getState().setFolderIntent(
      "host-home",
      {
        kind: "worktree",
        scripts: null,
        workspacePath: GIT_SUMMARY.workspacePath,
        repoIdentifier: GIT_SUMMARY.repoIdentifier,
        isPrimary: true,
        branch: {
          type: "new",
          name: "investigate-worktree-race",
          source: "main",
          carryUncommittedChanges: false,
        },
      },
      1,
    );

    const queryClient = renderDelayedBranchValidationHarness();

    expect(screen.getByTestId("folder-location-trigger").textContent).toContain(
      "New worktree",
    );
    expect(mocks.hostQueries).toHaveBeenCalledWith(
      expect.objectContaining({
        requests: [
          {
            method: "worktree.listBranches",
            params: {
              workspacePath: GIT_SUMMARY.workspacePath,
              includeRemote: true,
            },
          },
        ],
      }),
    );
    expect(
      readStagedWorktreeIntent({
        surface: "landing",
        hostId: "host-home",
        draftId: null,
      }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Create task" }));

    await waitFor(() => {
      expect(
        mocks.request.mock.calls.some(([method]) => method === "epic.create"),
      ).toBe(true);
    });
    const createEpicCall = mocks.request.mock.calls.find(
      ([method]) => method === "epic.create",
    );
    const createEpicPayload = createEpicCall?.[1];
    expect(createEpicPayload).toBeDefined();
    if (
      typeof createEpicPayload !== "object" ||
      createEpicPayload === null ||
      !("chat" in createEpicPayload) ||
      typeof createEpicPayload.chat !== "object" ||
      createEpicPayload.chat === null ||
      !("worktreeIntent" in createEpicPayload.chat)
    ) {
      throw new Error(
        "epic.create payload did not include chat.worktreeIntent",
      );
    }
    expect(createEpicPayload.chat.worktreeIntent).not.toBeNull();

    queryClient.clear();
  });

  it("shows unavailable, not loading, when unresolved metadata query is disabled by a missing host client", () => {
    mocks.hostClient.current = null;
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "unresolved",
          path: "/workspace/app",
          name: "app",
          repoIdentifier: { owner: "acme", repo: "app" },
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: undefined,
      isFetching: false,
      isPending: true,
      isLoading: false,
    };

    const queryClient = renderControl("stacked");

    expect(screen.queryByTestId("folder-row-loading")).toBeNull();
    expect(
      screen.getByTestId("folder-row-not-available").textContent,
    ).toContain("Not available on");
    expect(screen.getByTestId("folder-row-locate").textContent).toContain(
      "Locate on this host",
    );

    queryClient.clear();
  });

  // Next-use-only contract for worktreeBranchPrefix:
  // 1) a folder that resolves under the default seeds with traycer/<suffix>
  // 2) changing the setting mid-session does NOT retrofit already-seeded names
  // 3) a folder that resolves AFTER the change seeds with the new prefix
  it("applies worktree branch prefix next-use-only across mid-session resolves", async () => {
    const folderAPath = GIT_SUMMARY.workspacePath;
    const folderBPath = "/workspace/lib";
    const folderBRepo = { owner: "acme", repo: "lib" };
    const folderBSummary: WorktreeWorkspaceSummaryV15 = {
      workspacePath: folderBPath,
      isGitRepo: true,
      repoIdentifier: folderBRepo,
      mainBranch: "development",
      worktrees: [
        {
          worktreePath: folderBPath,
          branch: "development",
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

    // Mount with default prefix; only folder A is resolved.
    mocks.resolvedWorkspace.current = {
      folders: [
        {
          kind: "resolved",
          path: folderAPath,
          name: "app",
          repoIdentifier: GIT_REPO_IDENTIFIER,
        },
      ],
    };
    mocks.summariesQuery.current = {
      data: { workspaces: [GIT_SUMMARY] },
      isFetching: false,
      isPending: false,
      isLoading: false,
    };
    useWorkspaceFoldersStore.setState({
      byHost: {
        "host-home": {
          folders: [folderAPath],
          folderInfoByPath: {
            [folderAPath]: {
              path: folderAPath,
              name: "app",
              repoIdentifier: GIT_REPO_IDENTIFIER,
              hostId: "host-home",
            },
          },
          primaryPath: folderAPath,
        },
      },
    });

    const queryClient = renderControl("stacked");
    const stagingKey = {
      surface: "landing" as const,
      hostId: "host-home",
      draftId: null,
    };

    await waitFor(() => {
      const staged = readStagedWorktreeIntent(stagingKey);
      expect(staged?.entries).toHaveLength(1);
      expect(staged?.entries[0]).toMatchObject({
        kind: "worktree",
        workspacePath: folderAPath,
        branch: {
          type: "new",
          name: "traycer/swift-otter",
        },
      });
    });

    // Mid-session prefix change must leave folder A's staged name alone.
    act(() => {
      useSettingsStore.setState({ worktreeBranchPrefix: "anurag/" });
    });

    expect(readStagedWorktreeIntent(stagingKey)?.entries[0]).toMatchObject({
      kind: "worktree",
      workspacePath: folderAPath,
      branch: {
        type: "new",
        name: "traycer/swift-otter",
      },
    });

    // Folder B resolves after the change → seeds under the new prefix.
    // With two git folders present, composition inserts the repo slug
    // (`lib-swift-otter`); folder A stays on its original single-folder seed.
    act(() => {
      mocks.resolvedWorkspace.current = {
        folders: [
          {
            kind: "resolved",
            path: folderAPath,
            name: "app",
            repoIdentifier: GIT_REPO_IDENTIFIER,
          },
          {
            kind: "resolved",
            path: folderBPath,
            name: "lib",
            repoIdentifier: folderBRepo,
          },
        ],
      };
      mocks.summariesQuery.current = {
        data: { workspaces: [GIT_SUMMARY, folderBSummary] },
        isFetching: false,
        isPending: false,
        isLoading: false,
      };
      useWorkspaceFoldersStore.setState({
        byHost: {
          "host-home": {
            folders: [folderAPath, folderBPath],
            folderInfoByPath: {
              [folderAPath]: {
                path: folderAPath,
                name: "app",
                repoIdentifier: GIT_REPO_IDENTIFIER,
                hostId: "host-home",
              },
              [folderBPath]: {
                path: folderBPath,
                name: "lib",
                repoIdentifier: folderBRepo,
                hostId: "host-home",
              },
            },
            primaryPath: folderAPath,
          },
        },
      });
    });

    await waitFor(() => {
      const staged = readStagedWorktreeIntent(stagingKey);
      expect(staged?.entries).toHaveLength(2);
      const entryA = staged?.entries.find(
        (entry) => entry.workspacePath === folderAPath,
      );
      const entryB = staged?.entries.find(
        (entry) => entry.workspacePath === folderBPath,
      );
      expect(entryA).toMatchObject({
        branch: { type: "new", name: "traycer/swift-otter" },
      });
      expect(entryB).toMatchObject({
        kind: "worktree",
        workspacePath: folderBPath,
        branch: {
          type: "new",
          name: "anurag/lib-swift-otter",
        },
      });
    });

    queryClient.clear();
  });
});

function editorHandleForPrompt(prompt: string): ComposerPromptEditorHandle {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: prompt }],
      },
    ],
  };
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => content,
    isEmpty: () => prompt.length === 0,
    clear: () => undefined,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    rewriteImageAttachmentHashById: () => false,
    removeImageAttachmentById: () => undefined,
    insertDictatedText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}
