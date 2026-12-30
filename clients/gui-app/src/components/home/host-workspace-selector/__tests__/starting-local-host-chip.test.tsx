import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { useSyncExternalStore, type ReactNode } from "react";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostFleetEntry,
  LocalHostOutageSignal,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import type {
  HostControllerStatus,
  HostInstalledRecord,
  IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ActiveHostWorkspaceControls } from "@/components/home/host-workspace-selector/host-workspace-selector";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

/**
 * The composer's host chip while this machine's host is still starting.
 *
 * Driven through the real control with the real `useHostOptions`, selection
 * authority store, composer pin store and host-scope model. Only the external
 * boundaries are faked: the account registry answer, the host directory, the
 * runner host (local snapshot, installed record, controller-status lane) and
 * the window's "start page is waiting for its host" latch.
 */

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));
vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
  generateBrowserTabId: () => "page-test",
  subscribeBrowserTabId: () => () => {},
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
vi.mock("@/hooks/host/use-refresh-host-directory-on-open", () => ({
  useRefreshHostDirectoryOnOpen: () => undefined,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));
vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [], isLoading: false }),
}));
vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePathsForClient: () => ({
    data: { workspaces: [] },
    isFetching: false,
    isPending: false,
    isLoading: false,
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-workspaces-refresh", () => ({
  useWorktreeWorkspacesRefresh: () => ({
    canRefresh: false,
    refresh: () => Promise.resolve(),
    isRefreshing: false,
  }),
}));
vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: () => [],
  useHostQueriesWithResponseMap: () => new Map(),
}));
vi.mock("@/hooks/workspace/use-workspace-folder-actions", () => ({
  useWorkspaceFolderActionsForClient: () => ({
    pickAndPrepareFolders: () => Promise.resolve(null),
  }),
}));

const LOCAL_ID = "host-this-machine";
const OTHER_ID = "host-other-computer";
const LOCAL_NAME = "Studio Mac";
const OTHER_NAME = "Build Box";

const COMPOSER_KEY = composerSurfaceKey("tab-test");

/** What the account registry and the host directory currently answer. */
interface World {
  registry: readonly HostListItem[] | null;
  /** This machine's host process answers on its own socket. */
  localRunning: boolean;
  /** Whether the directory has adopted this machine's registry twin. */
  localListed: boolean;
  otherListed: boolean;
}

const world = vi.hoisted(() => ({
  state: {
    registry: null,
    localRunning: false,
    localListed: false,
    otherListed: false,
  } as World,
  version: 0,
  listeners: new Set<() => void>(),
}));
const runnerHostBox = vi.hoisted<{ current: MockRunnerHost | null }>(() => ({
  current: null,
}));

function publishWorld(change: Partial<World>): void {
  world.state = { ...world.state, ...change };
  world.version += 1;
  for (const listener of world.listeners) listener();
}

function subscribeWorld(listener: () => void): () => void {
  world.listeners.add(listener);
  return () => {
    world.listeners.delete(listener);
  };
}

function worldDirectory(state: World): readonly HostDirectoryEntry[] {
  const entries: HostDirectoryEntry[] = [];
  if (state.localRunning) {
    entries.push({
      hostId: LOCAL_ID,
      label: LOCAL_NAME,
      kind: "local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "1.4.2",
      transportDialability: "dialable",
    });
  } else if (state.localListed) {
    entries.push({
      hostId: LOCAL_ID,
      label: LOCAL_NAME,
      kind: "local",
      websocketUrl: null,
      version: "1.4.2",
      transportDialability: "not-dialable",
    });
  }
  if (state.otherListed) {
    entries.push({
      hostId: OTHER_ID,
      label: OTHER_NAME,
      kind: "remote",
      websocketUrl: "wss://relay.example/other",
      version: MINIMUM_HOST_VERSION,
      transportDialability: "dialable",
    });
  }
  return entries;
}

// Both lists change identity only when the world does.
let directoryCache: {
  readonly version: number;
  readonly entries: readonly HostDirectoryEntry[];
} | null = null;
function currentDirectory(): readonly HostDirectoryEntry[] {
  if (directoryCache === null || directoryCache.version !== world.version) {
    directoryCache = {
      version: world.version,
      entries: worldDirectory(world.state),
    };
  }
  return directoryCache.entries;
}

function useWorldSnapshot<T>(read: () => T): T {
  return useSyncExternalStore(subscribeWorld, read, read);
}

const noopSubscription = { dispose: () => undefined };
vi.mock("@/lib/host", () => {
  const directory = {
    getLocalHostId: () => LOCAL_ID,
    getLocalEntry: () =>
      currentDirectory().find((entry) => entry.kind === "local") ?? null,
    snapshot: () => currentDirectory(),
    onChange: () => noopSubscription,
  };
  const binding = { auth: null, directory };
  return {
    useHostBinding: () => binding,
    useHostClient: () => null,
    useHostRuntimeClient: () => null,
  };
});
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: useWorldSnapshot(currentDirectory),
    isError: false,
    isLoading: false,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => {
    const signedIn = useAuthStore((s) => s.status === "signed-in");
    const registry = useWorldSnapshot(() => world.state.registry);
    return {
      data: registry === null ? undefined : { hosts: registry },
      isError: false,
      isLoading: signedIn && registry === null,
      refetch: () => Promise.resolve(),
    };
  },
  useRegisteredHostsPollLiveness: () => undefined,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => runnerHostBox.current,
  useRunnerHostOrNull: () => runnerHostBox.current,
}));

function registryItem(
  hostId: string,
  displayName: string,
  connectivity: HostListItem["status"]["connectivity"],
): HostListItem {
  return {
    hostId,
    displayName,
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: hostId === OTHER_ID ? MINIMUM_HOST_VERSION : "1.4.2",
      lastSeenAt: null,
    },
  };
}

const IDLE_STATUS: HostControllerStatus = {
  download: null,
  mutation: null,
  installedVersion: "1.4.2",
  latestVersion: "1.4.2",
  stagedVersion: null,
  installedRuntimeVersion: null,
  runningRuntimeVersion: null,
  updateReady: false,
  activation: "activated",
  reachable: true,
  localAttempt: null,
  removedByUser: false,
  checkedAt: "2026-05-15T00:00:00Z",
  lastEnsureFailure: null,
  updateDeferral: null,
};
const SETTING_UP_STATUS: HostControllerStatus = {
  ...IDLE_STATUS,
  mutation: {
    kind: "ensure",
    progress: null,
    startedAt: "2026-05-15T00:00:00Z",
  },
};
const STOPPING_STATUS: HostControllerStatus = {
  ...IDLE_STATUS,
  mutation: {
    kind: "stopHost",
    progress: null,
    startedAt: "2026-05-15T00:00:00Z",
  },
};
const REFRESHING_STATUS: HostControllerStatus = {
  ...IDLE_STATUS,
  mutation: {
    kind: "refreshService",
    progress: null,
    startedAt: "2026-05-15T00:00:00Z",
  },
};
const INSTALLED_RECORD: HostInstalledRecord = {
  version: "1.4.2",
  installedAt: "2026-05-15T00:00:00Z",
  executablePath: "/test/traycer",
  source: { kind: "registry", value: "1.4.2" },
  archiveSha256: "",
  signatureKeyId: "",
  sizeBytes: 0,
  signatureVerifiedAt: null,
  platform: "linux",
  arch: "x64",
};

interface Rig {
  readonly runnerHost: MockRunnerHost;
  /** Settles the installed-record query as installed (stopped). */
  readonly arriveInstalledRecord: () => void;
  /** Settles the controller-status lane query. */
  readonly arriveStatus: (status: HostControllerStatus) => void;
  readonly queryClient: QueryClient;
}

function buildRig(): Rig {
  // Neither answers on its own: the test delivers each reading by hand.
  const never = <T,>(): Promise<T> => new Promise<T>(() => undefined);
  const notUsed = () => Promise.reject(new Error("not used in this test"));
  const hostManagement: IHostManagement = {
    getHostControllerStatus: () => never<HostControllerStatus>(),
    installedRecord: () => never<HostInstalledRecord | null>(),
    convergeReady: notUsed,
    applyStaged: notUsed,
    activateInstalled: notUsed,
    installVersion: notUsed,
    uninstallHost: notUsed,
    uninstallTraycer: notUsed,
    getRemovalState: () => Promise.resolve({ removedByUser: false }),
    clearRemoval: () => Promise.resolve(),
    restartHost: notUsed,
    getHostLogs: notUsed,
    runDoctor: notUsed,
    availableVersions: notUsed,
    registerService: notUsed,
    deregisterService: notUsed,
    registryCheck: notUsed,
    freePortAndRestart: (input) =>
      Promise.resolve({ kind: "applied" as const, ...input }),
    runDoctorRepairQueued: () => Promise.resolve({ kind: "applied" as const }),
    freePortAndRestartIfIdle: () =>
      Promise.resolve({
        kind: "dispatched" as const,
        outcome: { kind: "ok" as const, value: null },
      }),
    cliManifest: () => Promise.resolve(null),
    restartHostIfIdle: notUsed,
    restartHostServiceIfHostIdle: notUsed,
    runDoctorRepairIfIdle: notUsed,
    getHostName: notUsed,
    setHostName: notUsed,
  };
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
    hostManagement,
  });
  runnerHostBox.current = runnerHost;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return {
    runnerHost,
    queryClient,
    arriveInstalledRecord: () => {
      act(() => {
        queryClient.setQueryData(
          runnerQueryKeys.hostInstalledRecord(hostManagement),
          INSTALLED_RECORD,
        );
      });
    },
    arriveStatus: (next) => {
      act(() => {
        queryClient.setQueryData(
          runnerQueryKeys.hostControllerStatus(hostManagement),
          next,
        );
      });
    },
  };
}

const LOCAL_FLEET_ENTRY: HostFleetEntry = {
  hostId: LOCAL_ID,
  kind: "local",
  teamOwned: false,
  route: "direct",
};
const OTHER_FLEET_ENTRY: HostFleetEntry = {
  hostId: OTHER_ID,
  kind: "remote",
  teamOwned: false,
  route: "relay",
};

interface MountedAuthority {
  readonly authority: SelectionAuthorityFixture;
  /**
   * Ends the engine's own ensure of this machine's host as failed, and
   * resolves once the engine has taken the failure in.
   */
  readonly failEnsure: () => Promise<void>;
}

/**
 * The real selection engine, published into the real authority store before
 * the chip mounts. Its ensure of this machine's host is held in flight, which
 * is what keeps that lease `connecting` until the test ends it.
 */
function mountAuthority(
  hosts: readonly HostFleetEntry[],
  readyComputers: readonly string[],
): MountedAuthority {
  let settleEnsure: (outcome: EnsureOutcome) => void = () => undefined;
  const held = new Promise<EnsureOutcome>((settle) => {
    settleEnsure = settle;
  });
  // Registered after the engine's own reaction, so it runs after the engine
  // has recorded the outcome.
  const failEnsure = (): Promise<void> => {
    settleEnsure({ ok: false, reason: "host did not start", deferred: false });
    return held.then(() => undefined);
  };
  // A window no cloud serves: where a pool serves while this machine's host
  // starts, a following composer places on Traycer cloud and its chip says so.
  const authority = mountTestSelectionAuthority({
    pool: "disabled",
    hosts,
    localHostId: hosts.some((host) => host.hostId === LOCAL_ID)
      ? LOCAL_ID
      : null,
    readyComputers,
    localHostEnsure: { ensureReady: () => held },
  });
  return { authority, failEnsure };
}

/**
 * The engine under an expected outage from before it learns of any host: it
 * asks for no ensure of its own, and this machine's lease reads
 * `restarting-expected` until the test ends the outage.
 */
function mountAuthorityUnderOutage(
  hosts: readonly HostFleetEntry[],
  readyComputers: readonly string[],
): OutageAuthority {
  let inOutage = true;
  let notify: (inExpectedOutage: boolean) => void = () => undefined;
  const localHostOutage: LocalHostOutageSignal = {
    inExpectedOutage: () => inOutage,
    onChanged: (listener) => {
      notify = listener;
      return { dispose: () => undefined };
    },
  };
  const authority = mountTestSelectionAuthority({
    pool: "disabled",
    hosts: [],
    discovery: "pending",
    localHostOutage,
  });
  authority.publishFleet(hosts, LOCAL_ID);
  for (const hostId of readyComputers) authority.connectComputer(hostId);
  expect(leaseStatus(LOCAL_ID)).toBe("restarting-expected");
  return {
    authority,
    endOutage: () => {
      inOutage = false;
      notify(false);
    },
  };
}

interface OutageAuthority {
  readonly authority: SelectionAuthorityFixture;
  /** The host controller's lane frees; published with the fixture's next call. */
  readonly endOutage: () => void;
}

type EnsureOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly deferred: boolean;
    };

function leaseStatus(hostId: string): string | undefined {
  return useSelectionAuthorityStore
    .getState()
    .leases.find((lease) => lease.hostId === hostId)?.status;
}

/** Resolves once the store reports `hostId`'s lease in `status`. */
function leaseReaches(hostId: string, status: string): Promise<void> {
  return new Promise((resolve) => {
    if (leaseStatus(hostId) === status) {
      resolve();
      return;
    }
    const unsubscribe = useSelectionAuthorityStore.subscribe(() => {
      if (leaseStatus(hostId) !== status) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Fails the held ensure, which is the engine giving up on this machine. */
async function giveUp(
  authority: SelectionAuthorityFixture,
  failEnsure: () => Promise<void>,
): Promise<void> {
  expect(leaseStatus(LOCAL_ID)).toBe("connecting");
  await failEnsure();
  // The fixture publishes the engine's snapshots only when asked.
  const dead = leaseReaches(LOCAL_ID, "dead");
  act(() => {
    authority.advance(0);
  });
  await dead;
}

function pinComposerTo(hostId: string): void {
  act(() => {
    useSurfaceHostSelectionStore.getState().setSelection(COMPOSER_KEY, hostId);
  });
}

/**
 * The window's Start-page wait, set by the case. The real controller raises it
 * only once an attached authority aims at this machine, and holds it with no
 * effective host (`host-readiness-controller.test.tsx`, "Timing A"), so a case
 * that raises it mounts an attached authority first.
 */
function WindowHostLatches(props: {
  readonly startPageAwaitingHost: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{ ...base, startPageAwaitingHost: props.startPageAwaitingHost }}
    >
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

const ACTIVE_SCOPE = { kind: "active" } as const;
const FIXED_SCOPE = {
  kind: "fixed",
  hostId: LOCAL_ID,
  hostClient: null,
} as const;

/** The landing composer's controls, in a window that is or is not waiting for its host. */
function renderChip(
  rig: Rig,
  hostScope: typeof ACTIVE_SCOPE | typeof FIXED_SCOPE,
  startPageAwaitingHost: boolean,
): void {
  render(
    <QueryClientProvider client={rig.queryClient}>
      <TooltipProvider>
        <WindowHostLatches startPageAwaitingHost={startPageAwaitingHost}>
          <ActiveHostWorkspaceControls
            folderless={false}
            sandboxStaging={null}
            disabled={false}
            stagingKey={{ surface: "landing", hostId: null, draftId: null }}
            workspaceSeed={null}
            seedIntent={null}
            layout="inline"
            hostScope={hostScope}
          />
        </WindowHostLatches>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** The chip's words as a person reads them: the name, then its status word. */
function chipText(): string {
  const chip = screen.getByTestId("settings-host-switcher");
  const status =
    chip.querySelector('[data-testid="settings-host-switcher-status"]')
      ?.textContent ?? "";
  const all = chip.textContent;
  const label = all.slice(0, all.length - status.length);
  return [label, status].filter((word) => word.length > 0).join(" ");
}

/** This machine's host process answers, whatever the directory lists. */
function runLocalProcess(rig: Rig): void {
  act(() => {
    rig.runnerHost.setLocalHost({
      hostId: LOCAL_ID,
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "1.4.2",
      pid: 42,
      systemHostName: LOCAL_NAME,
      displayName: LOCAL_NAME,
      availability: "available",
    });
  });
}

function startLocalHost(rig: Rig): void {
  runLocalProcess(rig);
  act(() => {
    publishWorld({ localRunning: true, localListed: true });
  });
}

/** The account registry and the directory both list this machine. */
function listLocalRow(
  connectivity: HostListItem["status"]["connectivity"],
): void {
  act(() => {
    publishWorld({
      registry: [registryItem(LOCAL_ID, LOCAL_NAME, connectivity)],
      localListed: true,
    });
  });
}

const initialStatus = useAuthStore.getState().status;

// Query observers are told on a timer by default; delivering a reading inside
// `act` has to reach the chip before the next assertion.
beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  notifyManager.setScheduler((notify) => {
    notify();
  });
  world.state = {
    registry: null,
    localRunning: false,
    localListed: false,
    otherListed: false,
  };
  world.version = 0;
  directoryCache = null;
  useSelectionAuthorityStore.getState().reset();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  notifyManager.setScheduler(defaultScheduler);
  cleanup();
  useAuthStore.setState({ status: initialStatus });
  runnerHostBox.current = null;
});

/**
 * How a composer comes to show this machine: following it as the effective
 * host, pinned to it while another computer is effective, or fixed to it.
 */
type Composer = "following" | "pinned" | "fixed";

function mountStartingComposer(rig: Rig, composer: Composer): MountedAuthority {
  const pinned = composer === "pinned";
  const mounted = mountAuthority(
    pinned ? [OTHER_FLEET_ENTRY] : [LOCAL_FLEET_ENTRY],
    pinned ? [OTHER_ID] : [],
  );
  if (pinned) {
    mounted.authority.publishFleet(
      [LOCAL_FLEET_ENTRY, OTHER_FLEET_ENTRY],
      LOCAL_ID,
    );
  }
  expect(leaseStatus(LOCAL_ID)).toBe("connecting");
  expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
    pinned ? OTHER_ID : LOCAL_ID,
  );
  if (pinned) pinComposerTo(LOCAL_ID);
  renderChip(rig, composer === "fixed" ? FIXED_SCOPE : ACTIVE_SCOPE, false);
  return mounted;
}

/** The host answers, its lane frees and the engine connects to it. */
function finishStarting(rig: Rig, authority: SelectionAuthorityFixture): void {
  startLocalHost(rig);
  rig.arriveStatus(IDLE_STATUS);
  act(() => {
    authority.connectComputer(LOCAL_ID);
  });
  expect(leaseStatus(LOCAL_ID)).toBe("ready");
}

describe("composer host chip while this machine's host starts", () => {
  describe.each<Composer>(["following", "pinned", "fixed"])(
    "%s composer, lease connecting",
    (composer) => {
      it("reads connecting, setting up, then the name when the registry answers before the installed record", () => {
        const rig = buildRig();
        const { authority } = mountStartingComposer(rig, composer);
        expect(chipText()).toBe("Connecting…");

        listLocalRow("offline");
        expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

        rig.arriveInstalledRecord();
        expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

        rig.arriveStatus(SETTING_UP_STATUS);
        expect(chipText()).toBe(`${LOCAL_NAME} setting up`);

        finishStarting(rig, authority);
        expect(chipText()).toBe(LOCAL_NAME);
      });

      it("reads connecting, setting up, then the name when the installed record answers before the registry", () => {
        const rig = buildRig();
        const { authority } = mountStartingComposer(rig, composer);
        expect(chipText()).toBe("Connecting…");

        rig.arriveInstalledRecord();
        expect(chipText()).toBe("Connecting…");

        listLocalRow("offline");
        expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

        rig.arriveStatus(SETTING_UP_STATUS);
        expect(chipText()).toBe(`${LOCAL_NAME} setting up`);

        finishStarting(rig, authority);
        expect(chipText()).toBe(LOCAL_NAME);
      });

      it("reads connecting until the row is listed when the lane reports setting up first", () => {
        const rig = buildRig();
        const { authority } = mountStartingComposer(rig, composer);
        expect(chipText()).toBe("Connecting…");

        rig.arriveStatus(SETTING_UP_STATUS);
        expect(chipText()).toBe("Connecting…");

        listLocalRow("offline");
        expect(chipText()).toBe(`${LOCAL_NAME} setting up`);

        rig.arriveInstalledRecord();
        expect(chipText()).toBe(`${LOCAL_NAME} setting up`);

        finishStarting(rig, authority);
        expect(chipText()).toBe(LOCAL_NAME);
      });
    },
  );

  describe("lease restarting-expected, the controller lane busy before the engine asks", () => {
    function mountUnderOutage(): void {
      mountAuthorityUnderOutage(
        [LOCAL_FLEET_ENTRY, OTHER_FLEET_ENTRY],
        [OTHER_ID],
      );
    }

    it("reads connecting for a pinned composer whose row is not listed", () => {
      const rig = buildRig();
      mountUnderOutage();
      pinComposerTo(LOCAL_ID);
      renderChip(rig, ACTIVE_SCOPE, false);
      expect(chipText()).toBe("Connecting…");
    });

    it.each<Composer>(["pinned", "fixed"])(
      "reads connecting until a %s composer hears the lane is setting up",
      (composer) => {
        const rig = buildRig();
        mountUnderOutage();
        if (composer === "pinned") pinComposerTo(LOCAL_ID);
        renderChip(
          rig,
          composer === "fixed" ? FIXED_SCOPE : ACTIVE_SCOPE,
          false,
        );
        listLocalRow("offline");
        rig.arriveInstalledRecord();
        expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

        rig.arriveStatus(SETTING_UP_STATUS);
        expect(chipText()).toBe(`${LOCAL_NAME} setting up`);
      },
    );

    it("reads stopped when the lane is taking the host down", () => {
      const rig = buildRig();
      mountUnderOutage();
      renderChip(rig, FIXED_SCOPE, false);
      listLocalRow("offline");
      rig.arriveStatus(STOPPING_STATUS);
      rig.arriveInstalledRecord();
      expect(chipText()).toBe(`${LOCAL_NAME} stopped`);
    });

    it("reads connecting while the lane only refreshes the service", () => {
      const rig = buildRig();
      mountUnderOutage();
      renderChip(rig, FIXED_SCOPE, false);
      listLocalRow("offline");
      rig.arriveStatus(REFRESHING_STATUS);
      rig.arriveInstalledRecord();
      expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
    });
  });

  describe("following composer with no effective host", () => {
    function expectNoEffectiveHost(): void {
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();
    }

    it("shows this machine starting while the attached authority holds for it", () => {
      const rig = buildRig();
      mountAuthorityUnderOutage([LOCAL_FLEET_ENTRY], []);
      expect(useSelectionAuthorityStore.getState().attached).toBe(true);
      expectNoEffectiveHost();
      renderChip(rig, ACTIVE_SCOPE, true);
      expect(chipText()).toBe("Connecting…");

      listLocalRow("offline");
      expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
    });

    it("keeps this machine's row once the lane reports setting it up", () => {
      const rig = buildRig();
      mountAuthorityUnderOutage([LOCAL_FLEET_ENTRY], []);
      expect(useSelectionAuthorityStore.getState().attached).toBe(true);
      expectNoEffectiveHost();
      renderChip(rig, ACTIVE_SCOPE, true);

      listLocalRow("offline");
      expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

      rig.arriveStatus(SETTING_UP_STATUS);
      expect(chipText()).toBe(`${LOCAL_NAME} setting up`);
    });

    it("keeps this machine's row while it runs and the lane is still setting it up", () => {
      const rig = buildRig();
      const { authority, endOutage } = mountAuthorityUnderOutage(
        [LOCAL_FLEET_ENTRY],
        [],
      );
      expect(useSelectionAuthorityStore.getState().attached).toBe(true);
      expectNoEffectiveHost();
      renderChip(rig, ACTIVE_SCOPE, true);
      listLocalRow("offline");

      rig.arriveStatus(SETTING_UP_STATUS);
      expect(chipText()).toBe(`${LOCAL_NAME} setting up`);

      startLocalHost(rig);
      expectNoEffectiveHost();
      expect(chipText()).toBe(`${LOCAL_NAME} setting up`);

      rig.arriveStatus(IDLE_STATUS);
      act(() => {
        endOutage();
        authority.connectComputer(LOCAL_ID);
      });
      expect(leaseStatus(LOCAL_ID)).toBe("ready");
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
        LOCAL_ID,
      );
      expect(chipText()).toBe(LOCAL_NAME);
    });

    it("asks for a host when this machine's host already runs but is not listed", () => {
      const rig = buildRig();
      mountAuthorityUnderOutage([LOCAL_FLEET_ENTRY], []);
      expect(useSelectionAuthorityStore.getState().attached).toBe(true);
      expectNoEffectiveHost();
      runLocalProcess(rig);
      // Another computer is listed: with no row at all there is no chip.
      act(() => {
        publishWorld({
          registry: [registryItem(OTHER_ID, OTHER_NAME, "offline")],
          otherListed: true,
        });
      });
      renderChip(rig, ACTIVE_SCOPE, true);
      expect(chipText()).toBe("Select a host");
    });

    it("asks for a host when the window is not waiting for one", () => {
      const rig = buildRig();
      expectNoEffectiveHost();
      renderChip(rig, ACTIVE_SCOPE, false);
      listLocalRow("offline");
      expect(chipText()).toBe("Select a host");
    });

    it("asks for a host once the engine has given up on this machine", async () => {
      const rig = buildRig();
      const { authority, failEnsure } = mountAuthority([LOCAL_FLEET_ENTRY], []);
      await giveUp(authority, failEnsure);
      expectNoEffectiveHost();
      renderChip(rig, ACTIVE_SCOPE, true);
      listLocalRow("offline");
      expect(chipText()).toBe("Select a host");
    });
  });

  describe("readings taken before the host answers", () => {
    it.each<HostListItem["status"]["connectivity"]>(["connectable", "unknown"])(
      "reads connecting, not the bare name, when the registry says %s",
      (connectivity) => {
        const rig = buildRig();
        mountStartingComposer(rig, "following");
        listLocalRow(connectivity);
        expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
      },
    );

    it("reads connecting, not the bare name, when the directory lists the row before the registry answers", () => {
      const rig = buildRig();
      mountStartingComposer(rig, "following");
      act(() => {
        publishWorld({ localListed: true });
      });
      expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
    });
  });

  it("reads connecting for a pinned composer before the authority attaches", () => {
    const rig = buildRig();
    expect(useSelectionAuthorityStore.getState().attached).toBe(false);
    expect(leaseStatus(LOCAL_ID)).toBeUndefined();
    pinComposerTo(LOCAL_ID);
    renderChip(rig, ACTIVE_SCOPE, false);
    expect(chipText()).toBe("Connecting…");

    listLocalRow("offline");
    expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

    rig.arriveInstalledRecord();
    expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
  });

  it("keeps offline then stopped once the engine has given up on this machine", async () => {
    const rig = buildRig();
    const { authority, failEnsure } = mountAuthority([LOCAL_FLEET_ENTRY], []);
    await giveUp(authority, failEnsure);
    renderChip(rig, FIXED_SCOPE, false);
    listLocalRow("offline");
    expect(chipText()).toBe(`${LOCAL_NAME} offline`);

    rig.arriveInstalledRecord();
    expect(chipText()).toBe(`${LOCAL_NAME} stopped`);
  });

  it.each(["signed-in", "unverified"] as const)(
    "shows Connecting for a restored remote pin only during lookup (started %s)",
    (status) => {
      useAuthStore.setState({ status });
      const rig = buildRig();
      const { authority } = mountAuthority(
        [LOCAL_FLEET_ENTRY, OTHER_FLEET_ENTRY],
        [LOCAL_ID],
      );
      startLocalHost(rig);
      pinComposerTo(OTHER_ID);
      renderChip(rig, ACTIVE_SCOPE, false);
      if (status === "unverified") {
        expect(chipText()).toBe("Unavailable");
        act(() => useAuthStore.setState({ status: "signed-in" }));
      }
      expect(chipText()).toBe("Connecting…");

      act(() => {
        publishWorld({
          registry: [registryItem(OTHER_ID, OTHER_NAME, "connectable")],
          otherListed: true,
        });
        authority.connectComputer(OTHER_ID);
      });
      expect(chipText()).toBe(OTHER_NAME);
    },
  );

  it("keeps another computer offline while its lease connects", () => {
    const rig = buildRig();
    mountAuthority([LOCAL_FLEET_ENTRY, OTHER_FLEET_ENTRY], [LOCAL_ID]);
    expect(leaseStatus(OTHER_ID)).toBe("connecting");
    act(() => {
      publishWorld({
        registry: [
          registryItem(LOCAL_ID, LOCAL_NAME, "offline"),
          registryItem(OTHER_ID, OTHER_NAME, "offline"),
        ],
        localListed: true,
        otherListed: true,
      });
    });
    pinComposerTo(OTHER_ID);
    renderChip(rig, ACTIVE_SCOPE, false);
    expect(chipText()).toBe(`${OTHER_NAME} offline`);
  });

  it("reads this machine plainly when its host is running even if the lease still connects", () => {
    const rig = buildRig();
    mountAuthority([LOCAL_FLEET_ENTRY], []);
    expect(leaseStatus(LOCAL_ID)).toBe("connecting");
    startLocalHost(rig);
    act(() => {
      publishWorld({
        registry: [registryItem(LOCAL_ID, LOCAL_NAME, "connectable")],
      });
    });
    renderChip(rig, ACTIVE_SCOPE, false);
    expect(chipText()).toBe(LOCAL_NAME);
  });
});
