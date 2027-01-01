import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { deriveHostHealth } from "@/components/settings/host-scope/host-health";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type {
  HostListItem,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import type { HostOptions } from "@/components/settings/host-scope/use-host-options";

/**
 * Lease lookup is by host ID. Use two hosts with different verdicts so a
 * lookup that takes the first lease fails (see `host-scope-model.test.ts`).
 */
export function hostLeaseFixture(
  hostId: string,
  dead: HostLeaseSnapshot["dead"],
): HostLeaseSnapshot {
  return dead === null
    ? { hostId, status: "ready", dead: null }
    : { hostId, status: "dead", dead };
}

/**
 * Mock the panel's scope boundary so changes to its data sources stay local.
 * Keep fixtures outside `__tests__` for sibling suites.
 */
export function hostScopeOptionFixture(
  overrides: Partial<HostScopeOption> & { readonly hostId: string },
): HostScopeOption {
  return {
    name: overrides.hostId,
    isLocalMachine: true,
    isActive: true,
    connectable: true,
    settingUp: false,
    terminalRunNote: null,
    registered: true,
    platform: "darwin-arm64",
    version: "1.4.2",
    health: {
      state: "online",
      label: "Online",
      detail: null,
      tone: "live",
    },
    updateState: "current",
    entry: null,
    item: null,
    kind: "personal",
    sandbox: null,
    ...overrides,
  };
}

/**
 * An Automations host joined from its registry row and control plane summary,
 * for card and row-word tests that need to preserve their split.
 */
export function buildAutomationHostScopeOptionFixture(input: {
  readonly state: HostSandboxState;
  /** `null`: no registry row and no directory entry, an unenrolled sandbox. */
  readonly registryState: HostSandboxState | null;
  readonly updating: boolean;
  readonly connectivity: HostListItem["status"]["connectivity"];
}): HostScopeOption {
  const hostId = "sbx-host";
  const { registryState } = input;
  const registry =
    registryState === null
      ? null
      : sandboxHostListItemFixture(hostId, registryState, false);
  const host = buildHostScopeOptions({
    leases: [],
    authorityAttached: false,
    directory:
      registryState === null
        ? []
        : [sandboxHostEntryFixture(hostId, registryState, false)],
    registry:
      registry === null
        ? []
        : [
            {
              ...registry,
              status: { ...registry.status, connectivity: input.connectivity },
            },
          ],
    localHostId: null,
    activeHostId: null,
    localService: undefined,
    localPlatform: null,
    hasLiveSession: () => false,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: [
      sandboxSummaryFixture({
        id: "sbx-summary",
        hostId,
        kind: "automation",
        state: input.state,
        updating: input.updating,
      }),
    ],
    sandboxListFailed: false,
    nowMs: 0,
  }).find((option) => option.hostId === hostId);
  if (host === undefined) throw new Error("The sandbox host was not built");
  return host;
}

/**
 * Panel tests mock host hooks, so this fixture can pair `following`
 * with a null client. The status tests check when to follow. Production
 * selects the ambient client in `use-host-scope.ts`.
 */
export function hostScopeFixture(overrides: Partial<HostScope>): HostScope {
  const host =
    overrides.host === undefined
      ? hostScopeOptionFixture({ hostId: "host-a" })
      : overrides.host;
  const hosts = overrides.hosts ?? (host === null ? [] : [host]);
  return {
    hosts,
    readHostAtDispatch: (hostId) =>
      hosts.find((option) => option.hostId === hostId) ?? null,
    host,
    hostId: host?.hostId ?? null,
    hostLabel: host?.name ?? "No host",
    vanishedHostId: null,
    vanishedSelection: null,
    returnToActive: () => undefined,
    readOnly: false,
    activeHostId: host?.hostId ?? null,
    activeHost: host,
    isViewingActive: true,
    // Without a host there is nothing to follow.
    status: host === null ? "unreachable" : "following",
    client: null,
    setHostId: () => undefined,
    isLoading: false,
    listsFailed: false,
    retryLists: () => undefined,
    accountHasRegisteredHost: false,
    retryEntryStatus: null,
    nowMs: 0,
    ...overrides,
  };
}

/**
 * `following` tracks the effective host with a null ID. Naming the host
 * here would hide comparisons that work only for a `ready` binding.
 */
export function scopedHostBindingFixture(
  scope: HostScope,
): { readonly hostId: string | null } | null {
  if (scope.status === "following") return { hostId: null };
  if (scope.status === "ready") return { hostId: scope.hostId };
  return null;
}

/**
 * Mock `useHostOptions` for picker behavior. Test the list merge with the
 * real builder in `host-scope-model` tests.
 */
export function hostOptionsFixture(
  overrides: Partial<HostOptions>,
): HostOptions {
  const hosts = overrides.hosts ?? [
    hostScopeOptionFixture({ hostId: "host-a" }),
  ];
  return {
    hosts,
    readHosts: () => hosts,
    isLoading: false,
    directoryResolved: true,
    directoryFailed: false,
    listsResolved: true,
    listsFailed: false,
    retryLists: () => undefined,
    nowMs: 0,
    localHost: { running: false, settingUp: false, takingDown: false },
    ...overrides,
  };
}

/** A team's physical computer, connectable; `isLocalMachine` says whether this app runs on it. */
export function teamComputerOptionFixture(
  hostId: string,
  isLocalMachine: boolean,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    kind: "machine",
    isLocalMachine,
    isActive: false,
    connectable: true,
    item: {
      hostId,
      displayName: hostId,
      platform: "linux-x64",
      kind: "machine",
      publicKey: "pk",
      createdAt: new Date(0).toISOString(),
      updatePolicy: "manual",
      status: {
        connectivity: "connectable",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.4.2",
        lastSeenAt: new Date(0).toISOString(),
      },
      owner: { kind: "team", id: "team-a", name: "Alpha" },
    },
    sandbox: null,
  });
}

export function noHostsScopeModule() {
  const scope = hostScopeFixture({ host: null });
  const useHostScope = () => scope;
  return {
    useHostScope,
    useHostScopeFor: useHostScope,
    usePersonalHostScope: useHostScope,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
  };
}

export function unavailablePickFixture(
  hostId: string,
  status: "offline" | "connectable",
): HostScope {
  const entry = listedComputerEntry(hostId, "Mac", status);
  const health = deriveHostHealth({
    lease: { hostId, status: "dead", dead: { reason: "offline" } },
    entry,
    authorityAttached: true,
    isLocalMachine: false,
    item: null,
    hasLiveSession: false,
    service: undefined,
    nowMs: 0,
  });
  return hostScopeFixture({
    host: hostScopeOptionFixture({
      hostId,
      entry,
      health,
      connectable: false,
    }),
    hostLabel: "Mac",
    status: "unreachable",
    isViewingActive: false,
  });
}
