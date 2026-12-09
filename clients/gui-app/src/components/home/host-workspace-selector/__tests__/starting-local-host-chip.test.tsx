import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { useSyncExternalStore, type ReactNode } from "react";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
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
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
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
 * runner host (local snapshot, installed record, controller-status lane).
 */

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));
vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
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
      version: "1.4.2",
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
    const registry = useWorldSnapshot(() => world.state.registry);
    return {
      data: registry === null ? undefined : { hosts: registry },
      isError: false,
      isLoading: registry === null,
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
      appVersion: "1.4.2",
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
    maintenanceUpdateCheck: notUsed,
    maintenanceDoctor: notUsed,
    maintenanceInstallationInfo: notUsed,
    maintenanceInstallVersion: notUsed,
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
  const authority = mountTestSelectionAuthority({
    hosts,
    localHostId: hosts.some((host) => host.hostId === LOCAL_ID)
      ? LOCAL_ID
      : null,
    readyComputers,
    localHostEnsure: { ensureReady: () => held },
  });
  return { authority, failEnsure };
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

function pinComposerTo(hostId: string): void {
  act(() => {
    useSurfaceHostSelectionStore.getState().setSelection(COMPOSER_KEY, hostId);
  });
}

function Harness(props: {
  readonly queryClient: QueryClient;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
}

const ACTIVE_SCOPE = { kind: "active" } as const;

function renderChip(
  rig: Rig,
  hostScope:
    | { readonly kind: "active" }
    | {
        readonly kind: "fixed";
        readonly hostId: string;
        readonly hostClient: null;
      },
): void {
  render(
    <Harness queryClient={rig.queryClient}>
      <ActiveHostWorkspaceControls
        sandboxStaging={null}
        disabled={false}
        stagingKey={{ surface: "landing", hostId: null, draftId: null }}
        workspaceSeed={null}
        seedIntent={null}
        seedIntentOverride={null}
        layout="inline"
        hostScope={hostScope}
      />
    </Harness>,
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

function startLocalHost(rig: Rig): void {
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
    publishWorld({ localRunning: true, localListed: true });
  });
}

function listLocalRow(): void {
  act(() => {
    publishWorld({
      registry: [registryItem(LOCAL_ID, LOCAL_NAME, "offline")],
      localListed: true,
    });
  });
}

// Query observers are told on a timer by default; delivering a reading inside
// `act` has to reach the chip before the next assertion.
beforeEach(() => {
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
  notifyManager.setScheduler((notify) => {
    setTimeout(notify, 0);
  });
  cleanup();
  runnerHostBox.current = null;
});

type Arrival = "registry-first" | "installed-first";

describe("composer host chip while this machine's host starts", () => {
  describe.each<Arrival>(["registry-first", "installed-first"])(
    "following, lease connecting (%s)",
    (arrival) => {
      it("reads connecting through every arrival until the host is ready", () => {
        const rig = buildRig();
        const { authority } = mountAuthority([LOCAL_FLEET_ENTRY], []);
        expect(leaseStatus(LOCAL_ID)).toBe("connecting");
        renderChip(rig, ACTIVE_SCOPE);
        expect(chipText()).toBe("Connecting…");

        if (arrival === "registry-first") {
          listLocalRow();
          expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
          rig.arriveInstalledRecord();
        } else {
          rig.arriveInstalledRecord();
          listLocalRow();
        }
        expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

        rig.arriveStatus(SETTING_UP_STATUS);
        expect(chipText()).toBe(`${LOCAL_NAME} setting up`);

        startLocalHost(rig);
        rig.arriveStatus(IDLE_STATUS);
        act(() => {
          authority.connectComputer(LOCAL_ID);
        });
        expect(leaseStatus(LOCAL_ID)).toBe("ready");
        expect(chipText()).toBe(LOCAL_NAME);
      });
    },
  );

  it("reads connecting for a composer pinned to this machine before its row is listed", () => {
    const rig = buildRig();
    const { authority } = mountAuthority(
      [LOCAL_FLEET_ENTRY, OTHER_FLEET_ENTRY],
      [OTHER_ID],
    );
    expect(leaseStatus(LOCAL_ID)).toBe("connecting");
    pinComposerTo(LOCAL_ID);
    renderChip(rig, ACTIVE_SCOPE);
    expect(chipText()).toBe("Connecting…");

    listLocalRow();
    rig.arriveInstalledRecord();
    expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

    startLocalHost(rig);
    act(() => {
      authority.connectComputer(LOCAL_ID);
    });
    expect(leaseStatus(LOCAL_ID)).toBe("ready");
    expect(chipText()).toBe(LOCAL_NAME);
  });

  it("reads connecting while the authority has not attached", () => {
    const rig = buildRig();
    expect(useSelectionAuthorityStore.getState().attached).toBe(false);
    expect(leaseStatus(LOCAL_ID)).toBeUndefined();
    pinComposerTo(LOCAL_ID);
    renderChip(rig, ACTIVE_SCOPE);
    expect(chipText()).toBe("Connecting…");

    listLocalRow();
    expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);

    rig.arriveInstalledRecord();
    expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
  });

  describe("fixed to this machine", () => {
    const FIXED_SCOPE = {
      kind: "fixed",
      hostId: LOCAL_ID,
      hostClient: null,
    } as const;

    it("reads connecting while the lease connects, whatever the installed record says", () => {
      const rig = buildRig();
      mountAuthority([LOCAL_FLEET_ENTRY], []);
      expect(leaseStatus(LOCAL_ID)).toBe("connecting");
      renderChip(rig, FIXED_SCOPE);
      listLocalRow();
      rig.arriveInstalledRecord();
      expect(chipText()).toBe(`${LOCAL_NAME} · Connecting…`);
    });

    it("keeps offline then stopped once the engine has given up on it", async () => {
      const rig = buildRig();
      const { authority, failEnsure } = mountAuthority([LOCAL_FLEET_ENTRY], []);
      expect(leaseStatus(LOCAL_ID)).toBe("connecting");
      await failEnsure();
      // The fixture publishes the engine's snapshots only when asked.
      const dead = leaseReaches(LOCAL_ID, "dead");
      act(() => {
        authority.advance(0);
      });
      await dead;
      renderChip(rig, FIXED_SCOPE);
      listLocalRow();
      expect(chipText()).toBe(`${LOCAL_NAME} offline`);

      rig.arriveInstalledRecord();
      expect(chipText()).toBe(`${LOCAL_NAME} stopped`);
    });
  });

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
    renderChip(rig, ACTIVE_SCOPE);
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
    renderChip(rig, ACTIVE_SCOPE);
    expect(chipText()).toBe(LOCAL_NAME);
  });
});
