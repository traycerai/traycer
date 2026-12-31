import type { ReactNode } from "react";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import type {
  GitChangedFileV11,
  GitListChangedFilesResponseV11,
  SubmoduleChangeset,
  SubmodulePointer,
  WorktreeBindingSelectorRowV12,
} from "@traycer/protocol/host";
import type { HostRpcRegistry } from "@/lib/host";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useWsStreamClient,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { gitQueryKeys } from "@/lib/query-keys/git-query-keys";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  defaultEpicState,
  useGitPanelStore,
  type GitPanelSelectedRepo,
} from "@/stores/epics/git-panel-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { GitDiffPanelBodyLive } from "../git-diff-panel-body-live";
import {
  GitDiffPanelActions,
  GitDiffPanelRefreshProvider,
} from "../git-diff-panel-actions";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { gitDiffPanelSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { expectModuleHeaderPreview } from "./git-module-header-test-utils";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

interface RefreshTarget {
  readonly hostId: string | null;
  readonly rootRunningDir: string | null;
  readonly ignoreWhitespace: boolean;
}

const testState = vi.hoisted(() => ({
  rows: [] as WorktreeBindingSelectorRowV12[],
  snapshots: new Map<string, GitListChangedFilesResponseV11>(),
  capabilities: new Map<
    string,
    {
      readonly available: boolean;
      readonly gitVersion: string | null;
      readonly reason: string | null;
    }
  >(),
  availableCapability: {
    available: true,
    gitVersion: "2.45.0",
    reason: null,
  },
  prefetch: vi.fn(),
  refresh: vi.fn<(args: RefreshTarget) => Promise<void>>(),
  mobile: false,
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => testState.mobile,
}));

// The panel re-provides its own `StreamRuntimeContext` for the host its pin
// resolved to. `null` is that hook's FOLLOWING answer, so the panel falls back
// to the ambient binding this suite supplies - the client every OTHER
// assertion here is about. One arm below flips this to a pinned binding to
// prove the provider sits above the subscription.
const pinnedStreamBindingRef = vi.hoisted(() => ({
  value: null as StreamRuntimeBinding | null,
}));

// The hook returns the value to PROVIDE: the pin's own binding when this suite
// supplies one, else the ambient binding (following). `null` would now mean
// PENDING - no client at all - which is not what these arms drive.
vi.mock("@/hooks/host/use-surface-host-stream-binding", async () => {
  const { use } = await import("react");
  const { StreamRuntimeContext } =
    await import("@/lib/host/stream-runtime-context");
  return {
    useSurfaceHostStreamBinding: () =>
      pinnedStreamBindingRef.value ?? use(StreamRuntimeContext),
  };
});

/**
 * The transport `useGitListChangedFilesSubscription` was handed, recorded from
 * inside the mock.
 *
 * The real hook takes its client from `useWsStreamClient()` rather than from
 * its arguments, which is exactly why the wrong-host defect was invisible: the
 * pinned `hostId` it DOES take is a subscribe param, not a route, so a
 * subscribe carrying host B's name over host A's socket looks identical to a
 * correct one at every call site. Recording the context read here is what
 * makes the routing observable in a suite that otherwise mocks the hook out.
 */
const observedSubscriptionClients: Array<IHostStreamClient<HostStreamRpcRegistry> | null> =
  [];

// The bindings read is the panel's ONE host call, so it is also the only
// place a host that cannot answer shows up. `bindingsError` drives that arm;
// the default stays a resolved, non-empty read so every other test is
// unaffected.
//
// The error's CLASS is load-bearing, not decoration: only
// `HostTransportFailureError` means the host never answered, and the panel
// picks a different screen for anything else. Seeding a bare `Error` here
// would silently exercise the answered-refusal arm while reading like an
// offline host.
const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);

const bindingsState = vi.hoisted(() => ({
  error: null as HostRpcError | null,
  pending: false,
  refetch: vi.fn<() => Promise<unknown>>(),
}));

/** The host never answered - a dial/handshake failure, not a refusal. */
function transportFailure(message: string): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message,
    requestId: "req-test",
    method: "worktree.listBindingsForEpic",
    fatalDetails: null,
  });
}

/** The host answered, and the answer was a refusal. */
function answeredRefusal(message: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
    requestId: "req-test",
    method: "worktree.listBindingsForEpic",
    fatalDetails: null,
  });
}

function bindingsResult() {
  return {
    data: bindingsState.error === null ? { rows: testState.rows } : undefined,
    error: bindingsState.error,
    isPending: bindingsState.pending,
    refetch: bindingsState.refetch,
  };
}

vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpic: () => bindingsResult(),
  useWorktreeListBindingsForEpicForClient: () => bindingsResult(),
}));

interface PinTestReachability {
  status: "reachable" | "unreachable" | "checking" | "host-starting";
  hostLabel: string;
  unavailability: "offline" | null;
}

interface PinTestState {
  activeHostId: string | null;
  lastClientHostId: string | null;
  reachability: PinTestReachability;
  directory: Array<{ readonly hostId: string; readonly label: string }>;
}

const pinTestState = vi.hoisted((): PinTestState => ({
  activeHostId: "host-1",
  lastClientHostId: null,
  reachability: {
    status: "reachable",
    hostLabel: "Host One",
    unavailability: null,
  },
  directory: [{ hostId: "host-1", label: "Host One" }],
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => pinTestState.activeHostId,
}));

// The surface pin follows the effective host until the panel is pinned.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => pinTestState.activeHostId,
  useDerivedEffectiveHostId: () => pinTestState.activeHostId,
}));

/**
 * The task-default boundary `useSurfaceHostPin` reads before `effective`
 * (the same node-host-ids seam `use-surface-host-pin.test.tsx` mocks). Empty
 * by default so every pre-existing test in this file keeps resolving through
 * `effective` exactly as before; the task-default regressions below drive
 * this directly.
 */
const nodeHostIdsState = vi.hoisted<{ current: ReadonlySet<string> }>(() => ({
  current: new Set(),
}));
vi.mock("@/hooks/epic/use-epic-node-host-ids", () => ({
  useEpicNodeHostIds: () => nodeHostIdsState.current,
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => pinTestState.reachability,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: pinTestState.directory,
    fetchStatus: "idle",
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    pinTestState.lastClientHostId = hostId;
    return null;
  },
  // The panel resolves the host's DISPLAY NAME through the same module, for
  // the unreachable state's "Can't reach <host>" line. Mocking the module
  // replaces all of it, so this member has to exist here or the panel throws
  // on a hook that is undefined - a failure that would read as a render bug.
  useHostDirectoryEntryForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : (pinTestState.directory.find((entry) => entry.hostId === hostId) ??
        null),
}));

vi.mock("@/hooks/git/use-git-prefetch-worktree-status", () => ({
  useGitPrefetchWorktreeStatus: () => testState.prefetch,
}));

vi.mock("@/hooks/git/use-git-capabilities-query", () => ({
  useGitCapabilitiesQuery: (args: { readonly runningDir: string | null }) => {
    const runningDir = args.runningDir ?? "";
    return {
      data:
        testState.capabilities.get(runningDir) ?? testState.availableCapability,
      error: null,
      isPending: false,
    };
  },
}));

vi.mock("@/hooks/git/use-git-list-changed-files-subscription", () => ({
  useGitListChangedFilesSubscription: (args: {
    readonly runningDir: string | null;
  }) => {
    observedSubscriptionClients.push(useWsStreamClient());
    const data =
      args.runningDir === null
        ? null
        : (testState.snapshots.get(args.runningDir) ?? null);
    return {
      data,
      error: null,
      isPending: data === null,
      repoState: data?.repoState ?? null,
      repoMode: data?.repoMode ?? null,
      pollStartedAtMs: 1_000,
      // Unreported watcher health - what a host below `subscribeStatus@1.3`
      // yields, and the state these switcher tests are indifferent to.
      watcherStatus: null,
    };
  },
}));

vi.mock("@/hooks/git/use-git-list-changed-files-with-submodules", () => ({
  useGitListChangedFilesWithSubmodules: (args: {
    readonly runningDir: string | null;
  }) => ({
    data:
      args.runningDir === null
        ? null
        : (testState.snapshots.get(args.runningDir) ?? null),
    isPending: false,
    error: null,
  }),
}));

vi.mock("@/hooks/git/use-git-submodule-snapshot-refresh", () => ({
  useGitSubmoduleSnapshotRefresh: (args: RefreshTarget) => ({
    refresh: () => testState.refresh(args),
    isRefreshing: false,
  }),
}));

vi.mock("@/components/worktree/open-in-editor-button", () => ({
  OpenInEditorButton: (props: {
    readonly openTarget: {
      readonly workspacePath: string;
      readonly hostId: string;
    } | null;
  }) => (
    <button
      type="button"
      data-testid="mock-open-in-editor"
      data-workspace-path={props.openTarget?.workspacePath ?? ""}
      data-host-id={props.openTarget?.hostId ?? ""}
    >
      Open
    </button>
  ),
}));

vi.mock("@/components/worktree/worktree-picker-host-section", () => ({
  WorktreePickerHostSection: () => (
    <div data-testid="mock-worktree-picker-host-section" />
  ),
}));

vi.mock("../capability-gate", () => ({
  CapabilityGate: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));

vi.mock("../file-list", () => ({
  FileList: (props: {
    readonly runningDir: string;
    readonly files: ReadonlyArray<GitChangedFileV11>;
    readonly hideEmptySections: boolean;
  }) => (
    <div
      data-testid={`file-list-${props.runningDir}`}
      data-running-dir={props.runningDir}
      data-hide-empty-sections={props.hideEmptySections ? "true" : "false"}
    >
      {props.files.map((file) => (
        <span key={file.path}>{file.path}</span>
      ))}
    </div>
  ),
}));

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";

const normalPointer: SubmodulePointer = {
  kind: "normal",
  recordedPinSha: "1111111111",
  submoduleHeadSha: "2222222222",
  diverged: true,
  commitChanged: true,
  modifiedContent: true,
  untrackedContent: false,
};

const cleanPointer: SubmodulePointer = {
  ...normalPointer,
  recordedPinSha: "2222222222",
  diverged: false,
  commitChanged: false,
  modifiedContent: false,
  untrackedContent: false,
};

function row(
  overrides: Partial<WorktreeBindingSelectorRowV12>,
): WorktreeBindingSelectorRowV12 {
  return {
    hostId: "host-1",
    runningDir: "/repo",
    workspacePath: "/repo",
    worktreePath: null,
    mode: "local",
    isGitRepo: true,
    repoIdentifier: { owner: "acme", repo: "traycer-internal" },
    branch: "development",
    isPrimary: true,
    isImported: false,
    setupState: "not_required",
    disabledReason: null,
    sources: [],
    isGitResolvePending: false,
    ...overrides,
  };
}

function file(
  path: string,
  gitlink: SubmodulePointer | null,
): GitChangedFileV11 {
  return {
    path,
    previousPath: null,
    status: "modified",
    stage: "unstaged",
    isBinary: false,
    insertions: 1,
    deletions: 0,
    sizeBytes: 10,
    stagedOid: null,
    worktreeOid: null,
    gitlink,
  };
}

function stagedFile(
  path: string,
  gitlink: SubmodulePointer | null,
): GitChangedFileV11 {
  return {
    ...file(path, gitlink),
    stage: "staged",
  };
}

function changeset(overrides: Partial<SubmoduleChangeset>): SubmoduleChangeset {
  return {
    repoRoot: "/repo/traycer",
    parentPath: "traycer",
    branch: "main",
    repoState: { kind: "clean" },
    files: [],
    pointer: normalPointer,
    availability: { state: "ok" },
    ...overrides,
  };
}

function response(
  overrides: Partial<GitListChangedFilesResponseV11>,
): GitListChangedFilesResponseV11 {
  return {
    runningDir: "/repo",
    headSha: "deadbeefcafe",
    branch: "development",
    files: [],
    fingerprint: "fp",
    repoMode: "normal",
    repoState: { kind: "clean" },
    submodules: [],
    ...overrides,
  };
}

const rootSelected: GitPanelSelectedRepo = {
  hostId: "host-1",
  rootRunningDir: "/repo",
  repoRoot: "/repo",
};

/** A real, never-dialed transport - identity is all these arms compare. */
function streamClientFixture(): WsStreamClient<HostStreamRpcRegistry> {
  return new WsStreamClient<HostStreamRpcRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    // This endpoint resolves no host, so there is none to name.
    hostId: null,
    endpoint: () => null,
    bearer: () => null,
    userId: AUTHENTICATED_USER_FIXTURE_ID,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: {
      create: () => {
        throw new Error("stream client fixture should not open a websocket");
      },
    },
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
}

function renderPanel(selected: GitPanelSelectedRepo | null): QueryClient {
  useGitPanelStore.setState({
    stateByEpicId: {
      [EPIC_ID]: {
        ...defaultEpicState,
        selectedRepo: selected,
      },
    },
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  testState.rows.forEach((binding) => {
    const snapshot =
      testState.snapshots.get(binding.runningDir) ??
      response({ runningDir: binding.runningDir });
    queryClient.setQueryData(
      gitQueryKeys.listChangedFiles(binding.hostId, binding.runningDir, false),
      snapshot,
    );
  });

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <GitDiffPanelBodyLive epicId={EPIC_ID} tabId={TAB_ID} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

/**
 * Same as {@link renderPanel}, but exposes `rerender` so a test can mutate a
 * hoisted mock ref and force a fresh render off it.
 */
function renderPanelWithControls(selected: GitPanelSelectedRepo | null): {
  readonly queryClient: QueryClient;
  readonly rerender: () => void;
} {
  useGitPanelStore.setState({
    stateByEpicId: {
      [EPIC_ID]: {
        ...defaultEpicState,
        selectedRepo: selected,
      },
    },
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  testState.rows.forEach((binding) => {
    const snapshot =
      testState.snapshots.get(binding.runningDir) ??
      response({ runningDir: binding.runningDir });
    queryClient.setQueryData(
      gitQueryKeys.listChangedFiles(binding.hostId, binding.runningDir, false),
      snapshot,
    );
  });

  function makeElement(): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <GitDiffPanelRefreshProvider>
            <GitDiffPanelActions
              epicId={EPIC_ID}
              tabId={TAB_ID}
              mode="normal"
            />
            <GitDiffPanelBodyLive epicId={EPIC_ID} tabId={TAB_ID} />
          </GitDiffPanelRefreshProvider>
        </TooltipProvider>
      </QueryClientProvider>
    );
  }
  const view = render(makeElement());
  return { queryClient, rerender: () => view.rerender(makeElement()) };
}

function openSwitcher(): void {
  fireEvent.click(screen.getByTestId("git-diff-repo-switcher-trigger"));
}

describe("<GitDiffPanelBodyLive /> workspace switcher integration", () => {
  beforeEach(() => {
    cleanup();
    testState.prefetch.mockClear();
    testState.refresh.mockReset();
    testState.refresh.mockResolvedValue(undefined);
    testState.mobile = false;
    usePanelHeaderMenuStore.setState({ openBySurfaceKey: {} });
    testState.rows = [
      row({}),
      row({
        runningDir: "/other",
        workspacePath: "/other",
        repoIdentifier: { owner: "acme", repo: "other-repo" },
        branch: "main",
        isPrimary: false,
      }),
    ];
    testState.snapshots = new Map([
      ["/repo", response({})],
      [
        "/other",
        response({
          runningDir: "/other",
          branch: "main",
          files: [file("src/other.ts", null)],
        }),
      ],
    ]);
    testState.capabilities = new Map();
    bindingsState.error = null;
    bindingsState.pending = false;
    bindingsState.refetch.mockReset();
    bindingsState.refetch.mockResolvedValue(undefined);
    window.localStorage.clear();
    useGitPanelStore.setState({ stateByEpicId: {} });
    useSurfaceHostSelectionStore.getState().resetForTests();
    useSelectionAuthorityStore.getState().reset();
    pinTestState.activeHostId = "host-1";
    pinTestState.lastClientHostId = null;
    pinTestState.reachability = {
      status: "reachable",
      hostLabel: "Host One",
      unavailability: null,
    };
    pinTestState.directory = [{ hostId: "host-1", label: "Host One" }];
    nodeHostIdsState.current = new Set();
  });

  afterEach(() => {
    cleanup();
    useSelectionAuthorityStore.getState().reset();
    pinnedStreamBindingRef.value = null;
    observedSubscriptionClients.length = 0;
  });

  it("subscribes on the PINNED host's transport, not the app-wide one", () => {
    // Proves the re-provider sits ABOVE the subscription rather than beside
    // it. That adjacency is the whole fix and nothing else can see it: the
    // hook resolving the transport is correct either way, and the subscription
    // registry is correct either way - only their arrangement decides which
    // machine gets watched. `renderPanel` supplies no ambient binding, so a
    // panel that failed to re-provide would subscribe on `null`.
    const pinned = streamClientFixture();
    pinnedStreamBindingRef.value = {
      wsStreamClient: pinned,
      hostId: "host-1",
      retain: null,
    };

    renderPanel(rootSelected);

    expect(observedSubscriptionClients.length).toBeGreaterThan(0);
    expect([...new Set(observedSubscriptionClients)]).toEqual([pinned]);
  });

  it("renders the compact selector and removes the persistent repo tree", () => {
    renderPanel(rootSelected);

    expect(screen.getByTestId("git-diff-repo-switcher-trigger")).toBeDefined();
    expect(screen.queryByTestId("git-repo-tree")).toBeNull();
    expect(
      screen
        .getByTestId("mock-open-in-editor")
        .getAttribute("data-workspace-path"),
    ).toBe("/repo");
  });

  it("splits the active workspace picker badges into module and file counts", () => {
    testState.snapshots.set(
      "/repo",
      response({
        files: [file("traycer", normalPointer)],
        submodules: [
          changeset({
            files: Array.from({ length: 133 }, (_value, index) =>
              file(`src/submodule-${index}.ts`, null),
            ),
          }),
        ],
      }),
    );

    renderPanel(rootSelected);

    const trigger = screen.getByTestId("git-diff-repo-switcher-trigger");
    expect(trigger.getAttribute("aria-label")).toContain("1 changed submodule");
    expect(trigger.getAttribute("aria-label")).toContain("133 changed files");
    expect(screen.getByLabelText("1 changed submodule")).toBeDefined();
    expect(screen.getByLabelText("133 changed files")).toBeDefined();
    expect(screen.queryByLabelText("1 changed")).toBeNull();
    expect(screen.queryByLabelText("134 changed files")).toBeNull();
  });

  it("deduplicates dual-stage gitlink rows in the module badge", () => {
    testState.snapshots.set(
      "/repo",
      response({
        files: [
          stagedFile("traycer", normalPointer),
          file("traycer", normalPointer),
        ],
        submodules: [changeset({ files: [] })],
      }),
    );

    renderPanel(rootSelected);

    const trigger = screen.getByTestId("git-diff-repo-switcher-trigger");
    expect(trigger.getAttribute("aria-label")).toContain("1 changed submodule");
    expect(screen.getByLabelText("1 changed submodule")).toBeDefined();
    expect(screen.queryByLabelText("2 changed submodules")).toBeNull();
    expect(screen.queryByLabelText("1 changed file")).toBeNull();
  });

  it("selecting a workspace row updates the selected workspace and opener target", () => {
    renderPanel(rootSelected);
    openSwitcher();

    fireEvent.click(
      screen.getByTestId("git-diff-repo-switcher-root-other-repo"),
    );

    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual({
      hostId: "host-1",
      rootRunningDir: "/other",
      repoRoot: "/other",
    });
    expect(
      screen.getByTestId("file-list-/other").getAttribute("data-running-dir"),
    ).toBe("/other");
    expect(
      screen
        .getByTestId("mock-open-in-editor")
        .getAttribute("data-workspace-path"),
    ).toBe("/other");
  });

  it("omits nested submodule rows while submodule search keeps the parent workspace", () => {
    testState.snapshots.set(
      "/repo",
      response({
        submodules: [changeset({ files: [file("src/submodule.ts", null)] })],
      }),
    );
    renderPanel(rootSelected);
    openSwitcher();

    fireEvent.change(screen.getByRole("textbox", { name: "Search folders" }), {
      target: { value: "/repo/traycer" },
    });

    expect(
      screen.getByTestId("git-diff-repo-switcher-root-traycer-internal"),
    ).toBeDefined();
    expect(
      screen.queryByTestId("git-diff-repo-switcher-submodule-traycer"),
    ).toBeNull();
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
    expect(
      screen.getByTestId("git-module-group-submodule-traycer"),
    ).toBeDefined();
    expect(
      screen
        .getByTestId("mock-open-in-editor")
        .getAttribute("data-workspace-path"),
    ).toBe("/repo");
  });

  it("opens a legacy submodule selection at the workspace root without rewriting it", () => {
    testState.snapshots.set(
      "/repo",
      response({
        submodules: [changeset({ files: [] })],
      }),
    );

    renderPanel({
      hostId: "host-1",
      rootRunningDir: "/repo",
      repoRoot: "/repo/traycer",
    });

    expect(
      screen.getByTestId("git-diff-repo-switcher-trigger").textContent,
    ).toContain("traycer-internal");
    expect(
      screen
        .getByTestId("mock-open-in-editor")
        .getAttribute("data-workspace-path"),
    ).toBe("/repo");
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual({ ...rootSelected, repoRoot: "/repo/traycer" });
    expect(screen.getByTestId("git-module-group-root")).toBeDefined();
    expect(screen.getByTestId("git-module-no-changes-root")).toBeDefined();
  });

  it("renders a parent-reference-only submodule as a module group", async () => {
    testState.snapshots.set(
      "/repo",
      response({
        files: [file("traycer", normalPointer)],
        submodules: [changeset({ files: [] })],
      }),
    );

    renderPanel(rootSelected);

    expect(
      screen.getByTestId("git-module-group-submodule-traycer"),
    ).toBeDefined();
    await expectModuleHeaderPreview(
      screen.getByTestId("git-module-header-traycer"),
      "Checkout differs from parent reference",
    );
    expect(screen.getByText("Differs from parent")).toBeDefined();
    expect(screen.getByTestId("git-module-no-changes-traycer")).toBeDefined();
    expect(
      screen
        .getByTestId("git-diff-repo-switcher-trigger")
        .getAttribute("aria-label"),
    ).toContain("1 changed submodule");
    expect(screen.getByLabelText("1 changed submodule")).toBeDefined();
    expect(screen.queryByLabelText("1 changed file")).toBeNull();
    expect(screen.queryByText("Submodule reference:")).toBeNull();
  });

  it("renders the panel empty state when all modules are clean", () => {
    testState.snapshots.set(
      "/repo",
      response({
        submodules: [changeset({ pointer: cleanPointer })],
      }),
    );

    renderPanel(rootSelected);

    expect(screen.getByTestId("git-diff-empty-refresh")).toBeDefined();
    expect(screen.queryByTestId("git-module-no-changes-root")).toBeNull();
    expect(screen.queryByTestId("git-clean-modules-affordance")).toBeNull();
    expect(
      screen.queryByTestId("git-module-group-submodule-traycer"),
    ).toBeNull();
    expect(screen.queryByLabelText("1 changed submodule")).toBeNull();
  });

  it("surfaces old-host submodule-detail degradation in the integrated panel", () => {
    testState.snapshots.set(
      "/repo",
      response({
        files: [file("traycer", normalPointer)],
        submodules: [],
      }),
    );

    renderPanel(rootSelected);

    expect(
      screen.getByTestId("git-module-group-submodule-traycer"),
    ).toBeDefined();
    expect(screen.getByTestId("git-submodule-unavailable")).toBeDefined();
    expect(screen.queryByText("Submodule reference:")).toBeNull();
  });

  it("keeps unavailable submodule state on the parent workspace view", () => {
    testState.snapshots.set(
      "/repo",
      response({
        files: [file("traycer", normalPointer)],
        submodules: [
          changeset({
            availability: { state: "unavailable", reason: "git-error" },
          }),
        ],
      }),
    );

    renderPanel({
      hostId: "host-1",
      rootRunningDir: "/repo",
      repoRoot: "/repo/traycer",
    });

    expect(
      screen.getByTestId("git-module-group-submodule-traycer"),
    ).toBeDefined();
    expect(screen.getByTestId("git-submodule-unavailable")).toBeDefined();
    expect(
      screen
        .getByTestId("git-diff-repo-switcher-trigger")
        .getAttribute("data-unavailable"),
    ).toBeNull();
    expect(
      screen
        .getByTestId("git-diff-repo-switcher-trigger")
        .getAttribute("aria-invalid"),
    ).toBeNull();
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual({ ...rootSelected, repoRoot: "/repo/traycer" });
  });

  it("does not let module headers change the selected workspace", () => {
    testState.snapshots.set(
      "/repo",
      response({
        files: [file("traycer", normalPointer)],
        submodules: [changeset({ files: [file("src/submodule.ts", null)] })],
      }),
    );
    renderPanel(rootSelected);

    fireEvent.click(screen.getByTestId("git-module-header-traycer"));

    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
    expect(
      screen.getByTestId("git-module-group-submodule-traycer"),
    ).toBeDefined();
  });

  it("returns to the saved root when it reappears after a temporary fallback", async () => {
    const [repo, other] = testState.rows;
    testState.rows = [other];
    const { rerender } = renderPanelWithControls(rootSelected);

    await waitFor(() => {
      expect(
        useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
      ).toEqual(rootSelected);
      expect(screen.getByTestId("file-list-/other")).toBeDefined();
    });

    testState.rows = [other, repo];
    rerender();

    await waitFor(() => {
      expect(
        useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
      ).toEqual(rootSelected);
      expect(
        screen
          .getByTestId("mock-open-in-editor")
          .getAttribute("data-workspace-path"),
      ).toBe("/repo");
    });
  });

  it("refreshes the displayed fallback from the header without changing the saved root", async () => {
    const preferences = useSettingsStore.getState().diffViewerPreferences;
    try {
      useSettingsStore
        .getState()
        .patchDiffViewerPreferences({ ignoreWhitespace: true });
      testState.rows = [testState.rows[1]];
      renderPanelWithControls(rootSelected);
      await screen.findByTestId("file-list-/other");

      fireEvent.pointerDown(
        screen.getByRole("button", { name: "More Git Diff actions" }),
        { button: 0 },
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Refresh" }));

      expect(testState.refresh).toHaveBeenCalledExactlyOnceWith({
        hostId: "host-1",
        rootRunningDir: "/other",
        ignoreWhitespace: true,
      });
      expect(
        useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
      ).toEqual(rootSelected);
    } finally {
      useSettingsStore.setState({ diffViewerPreferences: preferences });
    }
  });

  it("refreshes the displayed default from the mobile menu without saving it", async () => {
    testState.mobile = true;
    testState.rows = [testState.rows[1]];
    renderPanel(null);
    await screen.findByTestId("file-list-/other");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More Git Diff actions" }),
      { button: 0 },
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Refresh" }));

    expect(testState.refresh).toHaveBeenCalledExactlyOnceWith({
      hostId: "host-1",
      rootRunningDir: "/other",
      ignoreWhitespace:
        useSettingsStore.getState().diffViewerPreferences.ignoreWhitespace,
    });
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toBeNull();
  });

  it("draws one More Git Diff actions button between the panel's header and body on a phone", async () => {
    testState.mobile = true;
    testState.rows = [testState.rows[1]];
    renderPanelWithControls(null);
    await screen.findByTestId("file-list-/other");

    expect(
      screen.getAllByRole("button", { name: "More Git Diff actions" }),
    ).toHaveLength(1);
  });

  it("displays the root with changes without saving a selection", () => {
    renderPanelWithControls(null);
    expect(
      screen
        .getByTestId("mock-open-in-editor")
        .getAttribute("data-workspace-path"),
    ).toBe("/other");
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toBeNull();
  });

  it("keeps an explicitly selected fallback when the saved root returns", async () => {
    const [repo, other] = testState.rows;
    testState.rows = [other];
    const { rerender } = renderPanelWithControls(rootSelected);
    const fallback = {
      hostId: "host-1",
      rootRunningDir: "/other",
      repoRoot: "/other",
    };

    await waitFor(() => {
      expect(
        useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
      ).toEqual(rootSelected);
      expect(screen.getByTestId("file-list-/other")).toBeDefined();
    });
    openSwitcher();
    fireEvent.click(
      screen.getByTestId("git-diff-repo-switcher-root-other-repo"),
    );

    testState.rows = [other, repo];
    rerender();
    await act(async () => {
      await useGitPanelStore.persist.rehydrate();
    });

    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(fallback);
    expect(screen.getByTestId("file-list-/other")).toBeDefined();
  });

  it("falls back to the best available root when the selected root disappears", async () => {
    testState.rows = [
      row({
        runningDir: "/other",
        workspacePath: "/other",
        repoIdentifier: { owner: "acme", repo: "other-repo" },
        branch: "main",
        isPrimary: false,
      }),
    ];
    testState.snapshots = new Map([
      [
        "/other",
        response({
          runningDir: "/other",
          branch: "main",
          files: [file("src/other.ts", null)],
        }),
      ],
    ]);

    renderPanel(rootSelected);

    await waitFor(() =>
      expect(screen.getByTestId("file-list-/other")).toBeDefined(),
    );
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
    expect(
      screen.getByTestId("file-list-/other").getAttribute("data-running-dir"),
    ).toBe("/other");
  });

  it("falls back when the selected root becomes unavailable", async () => {
    testState.capabilities.set("/repo", {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });

    renderPanel(rootSelected);

    await waitFor(() =>
      expect(screen.getByTestId("file-list-/other")).toBeDefined(),
    );
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
    expect(
      screen.getByTestId("file-list-/other").getAttribute("data-running-dir"),
    ).toBe("/other");
  });

  it("restores an unavailable root after it disappears and returns healthy", async () => {
    const [repo, other] = testState.rows;
    testState.capabilities.set("/repo", {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });
    const { rerender } = renderPanelWithControls(rootSelected);
    await waitFor(() =>
      expect(screen.getByTestId("file-list-/other")).toBeDefined(),
    );
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
    testState.rows = [other];
    rerender();
    expect(screen.getByTestId("file-list-/other")).toBeDefined();
    testState.capabilities.set("/repo", testState.availableCapability);
    testState.rows = [other, repo];
    rerender();
    await waitFor(() =>
      expect(
        screen
          .getByTestId("mock-open-in-editor")
          .getAttribute("data-workspace-path"),
      ).toBe("/repo"),
    );
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
  });

  it("renders the degraded state when the only Git root becomes unavailable", () => {
    testState.rows = [row({})];
    testState.snapshots = new Map([["/repo", response({})]]);
    testState.capabilities.set("/repo", {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });

    renderPanel(rootSelected);

    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
    // A broken worktree is a degrade, not "no folders" - the panel must not
    // reuse the empty "add folders" nudge, and must not hang on the skeleton.
    expect(screen.getByTestId("git-roots-unavailable")).toBeDefined();
    expect(screen.queryByText("Add a folder to see changes")).toBeNull();
    expect(screen.queryByTestId("diff-loading-skeleton")).toBeNull();
    // The picker SURVIVES the degrade. It used to be asserted absent here,
    // which codified the dead end: every degraded state is reached by a host
    // or workspace choice, and hiding the switcher removed the only control
    // that could make a different one.
    expect(screen.getByTestId("git-diff-repo-switcher-trigger")).toBeDefined();
    expect(screen.queryByText("No changes")).toBeNull();
  });

  it("renders the degraded empty state when EVERY Git root probes unavailable", () => {
    testState.capabilities.set("/repo", {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });
    testState.capabilities.set("/other", {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });

    renderPanel(rootSelected);

    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
    // Degraded, never an indefinite skeleton: with zero available roots the
    // default-pick settles to null and the panel must surface an explicit state.
    expect(screen.getByTestId("git-roots-unavailable")).toBeDefined();
    expect(screen.queryByTestId("diff-loading-skeleton")).toBeNull();
    // The picker SURVIVES the degrade. It used to be asserted absent here,
    // which codified the dead end: every degraded state is reached by a host
    // or workspace choice, and hiding the switcher removed the only control
    // that could make a different one.
    expect(screen.getByTestId("git-diff-repo-switcher-trigger")).toBeDefined();
  });

  it("recovers via retry once a previously unavailable root is readable again", async () => {
    testState.rows = [row({})];
    testState.snapshots = new Map([["/repo", response({})]]);
    testState.capabilities.set("/repo", {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });

    renderPanel(rootSelected);

    await waitFor(() =>
      expect(screen.getByTestId("git-roots-unavailable")).toBeDefined(),
    );

    // The worktree is restored; retry clears the probed-unavailable set so the
    // root is re-picked, re-probed against the fresh capability, and loads.
    testState.capabilities.set("/repo", testState.availableCapability);
    fireEvent.click(screen.getByTestId("git-roots-unavailable-retry"));

    await waitFor(() =>
      expect(
        screen.getByTestId("git-diff-repo-switcher-trigger"),
      ).toBeDefined(),
    );
    expect(screen.queryByTestId("git-roots-unavailable")).toBeNull();
    expect(
      useGitPanelStore.getState().stateByEpicId[EPIC_ID].selectedRepo,
    ).toEqual(rootSelected);
  });

  it("retry invalidates host-scoped git capability queries", async () => {
    testState.rows = [row({})];
    testState.snapshots = new Map([["/repo", response({})]]);
    testState.capabilities.set("/repo", {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });

    const queryClient = renderPanel(rootSelected);

    await waitFor(() =>
      expect(screen.getByTestId("git-roots-unavailable")).toBeDefined(),
    );

    const capabilityKey = hostQueryKeys.method<
      HostRpcRegistry,
      "git.getCapabilities"
    >("host-1", "git.getCapabilities", {
      hostId: "host-1",
      runningDir: "/repo",
      ignoreWhitespace: false,
    });
    queryClient.setQueryData(capabilityKey, {
      available: false,
      gitVersion: null,
      reason: "git unavailable",
    });
    const fileDiffKey = gitQueryKeys.fileDiff(
      "host-1",
      "/repo",
      "src/app.ts",
      null,
      "unstaged",
      "HEAD123",
      null,
      "abc123",
      false,
      null,
    );
    queryClient.setQueryData(fileDiffKey, { diff: "cached" });

    testState.capabilities.set("/repo", testState.availableCapability);
    fireEvent.click(screen.getByTestId("git-roots-unavailable-retry"));

    await waitFor(() =>
      expect(queryClient.getQueryState(capabilityKey)?.isInvalidated).toBe(
        true,
      ),
    );
    expect(queryClient.getQueryState(fileDiffKey)?.isInvalidated).toBe(false);
  });

  it("renders the no-changes state after the selector with no leftover tree row", () => {
    renderPanel(rootSelected);

    const trigger = screen.getByTestId("git-diff-repo-switcher-trigger");
    const noChanges = screen.getByText("No changes");
    expect(screen.queryByTestId("git-repo-tree")).toBeNull();
    expect(screen.getByTestId("git-diff-empty-refresh")).toBeDefined();
    expect(screen.queryByTestId("git-module-no-changes-root")).toBeNull();
    expect(
      Boolean(
        trigger.compareDocumentPosition(noChanges) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  // Rows the host marks `isGitResolvePending` (its cold view still resolving)
  // are pending, not dead: the panel keeps its loading skeleton - the host
  // sweep's `worktree.changed` push settles it - instead of the "No git
  // folders available" dead end.
  it("keeps the loading skeleton while every row's git facts are unverified", () => {
    testState.rows = [
      row({
        runningDir: "/wt/cold",
        workspacePath: "/repo",
        worktreePath: "/wt/cold",
        mode: "worktree",
        isGitRepo: false,
        disabledReason: "missing_worktree_path",
        isGitResolvePending: true,
      }),
    ];
    renderPanel(rootSelected);

    expect(screen.getByTestId("diff-loading-skeleton")).toBeDefined();
    expect(screen.queryByText("Add a folder to see changes")).toBeNull();
  });

  it("asks for a folder when the task has none", () => {
    testState.rows = [];
    renderPanel(null);

    expect(screen.getByText("Add a folder to see changes")).toBeDefined();
  });

  it("explains why the attached folder has no Git changes", () => {
    testState.rows = [
      row({ isGitRepo: false, repoIdentifier: null, branch: null }),
    ];
    renderPanel(null);

    expect(
      screen.getByText("No Git repository in this task's folders"),
    ).toBeDefined();
  });

  it("renders an unverified row as a muted checking badge in the switcher", () => {
    testState.rows = [
      row({}),
      row({
        runningDir: "/cold",
        workspacePath: "/cold",
        repoIdentifier: null,
        branch: null,
        isGitRepo: false,
        isPrimary: false,
        isGitResolvePending: true,
      }),
      row({
        runningDir: "/notes",
        workspacePath: "/notes",
        repoIdentifier: null,
        branch: null,
        isGitRepo: false,
        isPrimary: false,
        isGitResolvePending: false,
      }),
    ];
    renderPanel(rootSelected);
    openSwitcher();

    const pendingOption = screen.getByTestId(
      "git-diff-repo-switcher-root-cold",
    );
    expect(within(pendingOption).getByText("checking")).toBeDefined();
    expect(pendingOption.getAttribute("aria-disabled")).toBe("true");
    const resolvedOption = screen.getByTestId(
      "git-diff-repo-switcher-root-notes",
    );
    expect(within(resolvedOption).getByText("not git")).toBeDefined();
  });

  // Automatic root selection must never latch - bindings can arrive before
  // the task's agent records reveal its default host. Resolution still
  // happens; only the write is gone.
  it("resolves the current host without latching when the default root is already selected", () => {
    renderPanel(rootSelected);

    expect(
      useSurfaceHostSelectionStore.getState().selections[
        gitDiffPanelSurfaceKey(TAB_ID)
      ],
    ).toBeUndefined();
    expect(pinTestState.lastClientHostId).toBe("host-1");
  });

  it("writes the pin when a repo is picked in the switcher", () => {
    renderPanel(rootSelected);
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(gitDiffPanelSurfaceKey(TAB_ID), null);

    openSwitcher();
    fireEvent.click(
      screen.getByTestId("git-diff-repo-switcher-root-other-repo"),
    );

    expect(
      useSurfaceHostSelectionStore.getState().selections[
        gitDiffPanelSurfaceKey(TAB_ID)
      ],
    ).toBe("host-1");
  });

  /**
   * Automatic root selection must never write a pin off the task-default
   * boundary (`useEpicNodeHostIds`, mocked via `nodeHostIdsState`) - not on
   * the first resolve, and not when a late-arriving sole task host moves the
   * resolution again. An explicit pin still wins over the task default, and
   * an explicit workspace pick still latches.
   */
  describe("task-default resolution never auto-latches", () => {
    function hostRow(hostId: string, runningDir: string) {
      return row({
        hostId,
        runningDir,
        workspacePath: runningDir,
        repoIdentifier: { owner: "acme", repo: hostId },
      });
    }

    it("resolves an initial usable A binding with no task hosts yet, then a late sole B with no pin either time, and still lets an explicit pick latch", async () => {
      // No task hosts yet, so this resolves through `effective` (host-a).
      nodeHostIdsState.current = new Set();
      pinTestState.activeHostId = "host-a";
      pinTestState.directory = [{ hostId: "host-a", label: "Host A" }];
      testState.rows = [hostRow("host-a", "/repo-a")];
      // No row matches the selected repo, so the auto-pick branch resolves it.
      const { rerender } = renderPanelWithControls({
        hostId: "unresolved",
        rootRunningDir: "/none",
        repoRoot: "/none",
      });

      await waitFor(() => {
        expect(pinTestState.lastClientHostId).toBe("host-a");
      });
      expect(
        useGitPanelStore.getState().stateByEpicId[EPIC_ID]?.selectedRepo,
      ).toEqual({
        hostId: "unresolved",
        rootRunningDir: "/none",
        repoRoot: "/none",
      });
      expect(
        screen
          .getByTestId("mock-open-in-editor")
          .getAttribute("data-workspace-path"),
      ).toBe("/repo-a");
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          gitDiffPanelSurfaceKey(TAB_ID)
        ],
      ).toBeUndefined();

      // The task now names exactly one host, different from `effective`.
      nodeHostIdsState.current = new Set(["host-b"]);
      pinTestState.directory = [
        { hostId: "host-a", label: "Host A" },
        { hostId: "host-b", label: "Host B" },
      ];
      testState.rows = [hostRow("host-b", "/repo-b")];
      rerender();

      await waitFor(() => {
        expect(pinTestState.lastClientHostId).toBe("host-b");
      });
      expect(
        useGitPanelStore.getState().stateByEpicId[EPIC_ID]?.selectedRepo,
      ).toEqual({
        hostId: "unresolved",
        rootRunningDir: "/none",
        repoRoot: "/none",
      });
      expect(
        screen
          .getByTestId("mock-open-in-editor")
          .getAttribute("data-workspace-path"),
      ).toBe("/repo-b");
      // Two resolutions, neither one a write.
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          gitDiffPanelSurfaceKey(TAB_ID)
        ],
      ).toBeUndefined();

      // The surviving path: picking a workspace explicitly still latches
      // whatever host it just resolved to (host-b).
      openSwitcher();
      fireEvent.click(screen.getByTestId("git-diff-repo-switcher-root-host-b"));

      expect(
        useSurfaceHostSelectionStore.getState().selections[
          gitDiffPanelSurfaceKey(TAB_ID)
        ],
      ).toBe("host-b");
    });

    it("keeps an explicit/saved pin on its own host when a sole task host later names a different one", async () => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(gitDiffPanelSurfaceKey(TAB_ID), "host-a");
      pinTestState.directory = [
        { hostId: "host-a", label: "Host A" },
        { hostId: "host-b", label: "Host B" },
      ];
      testState.rows = [hostRow("host-a", "/repo-a")];
      const { rerender } = renderPanelWithControls({
        hostId: "host-a",
        rootRunningDir: "/repo-a",
        repoRoot: "/repo-a",
      });

      await waitFor(() => {
        expect(pinTestState.lastClientHostId).toBe("host-a");
      });

      // A sole task host now names host-b, but the pin still outranks it.
      nodeHostIdsState.current = new Set(["host-b"]);
      rerender();

      expect(
        useSurfaceHostSelectionStore.getState().selections[
          gitDiffPanelSurfaceKey(TAB_ID)
        ],
      ).toBe("host-a");
      await waitFor(() => {
        expect(pinTestState.lastClientHostId).toBe("host-a");
      });
    });

    it("recovers via retry without latching, so a late sole task host can still redirect it", async () => {
      nodeHostIdsState.current = new Set();
      pinTestState.activeHostId = "host-a";
      pinTestState.directory = [{ hostId: "host-a", label: "Host A" }];
      testState.rows = [hostRow("host-a", "/repo-a")];
      testState.capabilities.set("/repo-a", {
        available: false,
        gitVersion: null,
        reason: "git unavailable",
      });
      const { rerender } = renderPanelWithControls({
        hostId: "unresolved",
        rootRunningDir: "/none",
        repoRoot: "/none",
      });

      await waitFor(() =>
        expect(screen.getByTestId("git-roots-unavailable")).toBeDefined(),
      );

      // The worktree recovers; retry re-picks host-a without latching it.
      testState.capabilities.set("/repo-a", testState.availableCapability);
      fireEvent.click(screen.getByTestId("git-roots-unavailable-retry"));

      await waitFor(() => {
        expect(pinTestState.lastClientHostId).toBe("host-a");
      });
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          gitDiffPanelSurfaceKey(TAB_ID)
        ],
      ).toBeUndefined();

      // A sole task host now names host-b - nothing the retry left behind
      // blocks the redirect.
      nodeHostIdsState.current = new Set(["host-b"]);
      pinTestState.directory = [
        { hostId: "host-a", label: "Host A" },
        { hostId: "host-b", label: "Host B" },
      ];
      testState.rows = [hostRow("host-b", "/repo-b")];
      rerender();

      await waitFor(() => {
        expect(pinTestState.lastClientHostId).toBe("host-b");
      });
      expect(
        useGitPanelStore.getState().stateByEpicId[EPIC_ID]?.selectedRepo,
      ).toEqual({
        hostId: "unresolved",
        rootRunningDir: "/none",
        repoRoot: "/none",
      });
      expect(
        screen
          .getByTestId("mock-open-in-editor")
          .getAttribute("data-workspace-path"),
      ).toBe("/repo-b");
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          gitDiffPanelSurfaceKey(TAB_ID)
        ],
      ).toBeUndefined();
    });
  });

  it("auto-follows to the effective host and renders normal content when the pinned host is dead (D6 sticky return, no dead-state screen)", async () => {
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(gitDiffPanelSurfaceKey(TAB_ID), "host-1");
    // host-1 (the pin) is dead; host-2 is the effective host and can serve.
    pinTestState.activeHostId = "host-2";
    testState.rows = [row({ hostId: "host-2" })];
    testState.snapshots = new Map([["/repo", response({})]]);
    useSelectionAuthorityStore.setState({
      attached: true,
      effectiveHostId: "host-2",
      servingPeer: { kind: "computer", hostId: "host-2" },
      leases: [
        { hostId: "host-1", status: "dead", dead: { reason: "offline" } },
        { hostId: "host-2", status: "ready", dead: null },
      ],
    });

    renderPanel(rootSelected);

    // The pin is deposed, so the surface resolves to the effective host and the
    // requester it asks for is host-2, never the dead host-1 - there is no
    // separate dead-state screen to fall back to (it was deleted).
    await waitFor(() => {
      expect(pinTestState.lastClientHostId).toBe("host-2");
    });
    expect(screen.queryByTestId("git-diff-panel-pinned-host-dead")).toBeNull();
    await waitFor(() => {
      expect(
        screen.getByTestId("git-diff-repo-switcher-trigger"),
      ).toBeDefined();
    });
    // The pin ITSELF survives the death - only the resolution moved. This is
    // what makes the return sticky once host-1 is usable again.
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        gitDiffPanelSurfaceKey(TAB_ID)
      ],
    ).toBe("host-1");
  });

  /**
   * The gap the arm above does NOT cover, and could not: it hands the store a
   * lease already reading `dead`, so it proves the panel re-points when the
   * authority has reached a verdict. It proves nothing about a host that goes
   * offline and never earns one.
   *
   * That is the reported failure. Deposition needs
   * `CONFIRMED_DEATH_REFUSAL_STREAK` transport-confirmed refusals; the panel
   * dials once and host-scoped queries disable every automatic recovery route,
   * so the streak stalls, the pin stays honored, and the panel sits on a host
   * it cannot reach. Everything below is about being RECOVERABLE there -
   * without the authority having to agree first.
   */
  describe("pinned host that cannot answer", () => {
    function renderPinnedToUnreachableHost(): void {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(gitDiffPanelSurfaceKey(TAB_ID), "host-2");
      pinTestState.activeHostId = "host-1";
      pinTestState.directory = [
        { hostId: "host-1", label: "Host One" },
        { hostId: "host-2", label: "Host Two" },
      ];
      // The lease deliberately does NOT read `dead` - that is the whole point.
      // host-2 is quiet, not confirmed gone, which is the state the refusal
      // streak leaves it in.
      useSelectionAuthorityStore.setState({
        attached: true,
        effectiveHostId: "host-1",
        servingPeer: { kind: "computer", hostId: "host-1" },
        leases: [
          { hostId: "host-1", status: "ready", dead: null },
          { hostId: "host-2", status: "connecting", dead: null },
        ],
      });
      bindingsState.error = transportFailure("host unreachable");
      renderPanel(rootSelected);
    }

    it("keeps the host picker reachable so the pin can be changed", () => {
      renderPinnedToUnreachableHost();

      // The regression in one assertion: the switcher (whose popover carries
      // `WorktreePickerHostSection`) must outlive the failure that a host pick
      // caused. Without it the pin is unreachable, persisted, and permanent.
      const trigger = screen.getByTestId("git-diff-repo-switcher-trigger");
      expect(trigger).toBeDefined();
      fireEvent.click(trigger);
      expect(
        screen.getByTestId("mock-worktree-picker-host-section"),
      ).toBeDefined();
    });

    it("names the unreachable host instead of nudging the user to add folders", () => {
      renderPinnedToUnreachableHost();

      expect(screen.getByTestId("git-host-unreachable")).toBeDefined();
      expect(screen.getByText("Can't reach Host Two")).toBeDefined();
      // "Add folders to the agent to get started" names a remedy on a
      // machine that never answered, and cannot be told apart from a host that
      // answered with nothing.
      expect(screen.queryByText("Add a folder to see changes")).toBeNull();
    });

    it("re-dials on Retry, since nothing else will", () => {
      renderPinnedToUnreachableHost();

      fireEvent.click(screen.getByTestId("git-host-unreachable-retry"));

      expect(bindingsState.refetch).toHaveBeenCalled();
    });

    it("redials the pinned computer's remote sessions on Retry", () => {
      renderPinnedToUnreachableHost();
      redialRemoteSessionsFor.mockClear();

      fireEvent.click(screen.getByTestId("git-host-unreachable-retry"));

      expect(redialRemoteSessionsFor).toHaveBeenCalledExactlyOnceWith(
        "host-2",
        "user-retry",
      );
    });

    it("clears the pin on 'Use default host' and follows the effective host", async () => {
      renderPinnedToUnreachableHost();

      fireEvent.click(screen.getByTestId("git-host-unreachable-use-active"));

      // Unpinned, not re-pinned: the surface resolves to `effective` from here
      // and follows it, which is the same resting state a panel that was never
      // pinned is in.
      await waitFor(() => {
        expect(
          useSurfaceHostSelectionStore.getState().selections[
            gitDiffPanelSurfaceKey(TAB_ID)
          ],
        ).toBeUndefined();
      });
      expect(pinTestState.lastClientHostId).toBe("host-1");
    });

    it("hides 'Use default host' when the panel already uses that host", () => {
      // Pinned to the EFFECTIVE host: clearing the pin would move nothing, so
      // the action must not be offered - a button that cannot change the
      // outcome reads as a remedy that failed.
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(gitDiffPanelSurfaceKey(TAB_ID), "host-1");
      pinTestState.activeHostId = "host-1";
      bindingsState.error = transportFailure("host unreachable");

      renderPanel(rootSelected);

      expect(screen.getByTestId("git-host-unreachable")).toBeDefined();
      expect(
        screen.queryByTestId("git-host-unreachable-use-active"),
      ).toBeNull();
    });

    it("hides 'Use default host' after the panel falls back from a dead pinned host", () => {
      // The pin still names host-2, but the authority has declared it dead, so
      // the panel has already auto-followed to host-1 and it is host-1's read
      // that failed. Reading the raw preference here would offer to switch to
      // the machine the panel is already on - clearing a sticky pin, moving
      // nothing, and leaving the same error on screen.
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(gitDiffPanelSurfaceKey(TAB_ID), "host-2");
      pinTestState.activeHostId = "host-1";
      pinTestState.directory = [
        { hostId: "host-1", label: "Host One" },
        { hostId: "host-2", label: "Host Two" },
      ];
      useSelectionAuthorityStore.setState({
        attached: true,
        effectiveHostId: "host-1",
        servingPeer: { kind: "computer", hostId: "host-1" },
        leases: [
          { hostId: "host-1", status: "ready", dead: null },
          { hostId: "host-2", status: "dead", dead: { reason: "offline" } },
        ],
      });
      bindingsState.error = transportFailure("host unreachable");

      renderPanel(rootSelected);

      expect(screen.getByTestId("git-host-unreachable")).toBeDefined();
      // Deposed: the panel resolves to host-1, which is also what unpinning
      // would land on.
      expect(pinTestState.lastClientHostId).toBe("host-1");
      expect(
        screen.queryByTestId("git-host-unreachable-use-active"),
      ).toBeNull();
    });

    it("keeps Retry pending until the re-dial actually settles", async () => {
      // `useRefreshSpinner` holds the spinner for a 350ms MINIMUM regardless of
      // the promise, so "spinner visible right after the click" is true whether
      // or not the retry tracks the read - asserting only that measures
      // nothing. The discriminating question is what happens PAST that window
      // with the read still in flight: tracked, the button is still disabled;
      // fire-and-forget, it re-enabled at 350ms and a second click can stack
      // another dial on the first.
      const settles: Array<() => void> = [];
      bindingsState.refetch.mockImplementation(
        () =>
          new Promise<unknown>((resolve) => {
            settles.push(() => resolve(undefined));
          }),
      );
      vi.useFakeTimers();
      try {
        renderPinnedToUnreachableHost();
        fireEvent.click(screen.getByTestId("git-host-unreachable-retry"));
        await act(async () => {
          await Promise.resolve();
        });

        const retryDisabled = (): boolean =>
          screen
            .getByTestId("git-host-unreachable-retry")
            .hasAttribute("disabled");
        expect(retryDisabled()).toBe(true);

        // Well past the minimum-visible window; the refetch has NOT resolved.
        await act(async () => {
          vi.advanceTimersByTime(2_000);
          await Promise.resolve();
        });
        expect(retryDisabled()).toBe(true);
        expect(bindingsState.refetch).toHaveBeenCalledTimes(1);

        // Now let the read finish, and the affordance comes back.
        await act(async () => {
          for (const settle of settles) settle();
          await Promise.resolve();
          vi.advanceTimersByTime(1_000);
          await Promise.resolve();
        });
        expect(retryDisabled()).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("surfaces the host's own reason when it ANSWERED with a refusal", () => {
      // Not a reachability failure: the machine replied. Saying "can't reach"
      // here would repeat, one layer up, the defect this panel was fixed for -
      // asserting a remedy the user cannot act on while hiding the one fact
      // that could point at a cause.
      bindingsState.error = answeredRefusal(
        "worktree.listBindingsForEpic: not authorized",
      );

      renderPanel(rootSelected);

      expect(screen.getByTestId("git-bindings-unreadable")).toBeDefined();
      expect(
        screen.getByTestId("git-bindings-unreadable-message").textContent,
      ).toBe("worktree.listBindingsForEpic: not authorized");
      expect(screen.queryByTestId("git-host-unreachable")).toBeNull();
      expect(screen.queryByText("Add a folder to see changes")).toBeNull();
    });

    it("keeps the host picker reachable on an answered refusal too", () => {
      bindingsState.error = answeredRefusal("internal error");

      renderPanel(rootSelected);

      const trigger = screen.getByTestId("git-diff-repo-switcher-trigger");
      fireEvent.click(trigger);
      expect(
        screen.getByTestId("mock-worktree-picker-host-section"),
      ).toBeDefined();
    });
  });

  describe("on Traycer cloud with no computer serving", () => {
    it("draws one Connect a computer and never the loading skeleton", async () => {
      mountTestSelectionAuthority({ hosts: [] });
      pinTestState.activeHostId = null;
      pinTestState.directory = [];
      testState.rows = [];
      // The bindings read has no host to answer it: it is pending for ever.
      bindingsState.pending = true;
      vi.useFakeTimers();
      try {
        renderPanel(rootSelected);
        await act(async () => {
          vi.advanceTimersByTime(60_000);
          await Promise.resolve();
        });

        expect(screen.getAllByTestId("git-diff-computer-needed")).toHaveLength(
          1,
        );
        expect(screen.getByText("Connect a computer")).toBeDefined();
        expect(screen.queryByTestId("diff-loading-skeleton")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
