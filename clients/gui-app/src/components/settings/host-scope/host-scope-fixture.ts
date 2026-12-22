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
import type {
  HostListSourceState,
  HostOptions,
} from "@/components/settings/host-scope/use-host-options";

/**
 * A lease for one host, for suites that drive `buildHostScopeOptions` directly.
 *
 * TAKES THE HOST ID AS ITS FIRST ARGUMENT, deliberately and unavoidably. The
 * builder looks each row's lease up BY ID, and a sealed probe showed what a
 * fixture that hides that costs: degrading `useHostLease`'s `find(hostId)` to
 * `leases[0]` SURVIVED its probe, because every suite seeded exactly one lease
 * and a wrong-host answer was indistinguishable from a right one. A helper
 * that defaulted the id would rebuild that blind spot here, one layer down.
 *
 * Any assertion about lease-derived health owes at least two hosts with
 * DIFFERENT verdicts; `host-scope-model.test.ts` carries that pin.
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
 * A ready `HostScope` for panel tests.
 *
 * Panels depend on the SCOPE, not on the six hooks it composes, so tests mock
 * at that boundary. Reaching through to `useRegisteredHosts` /
 * `useHostDirectoryList` / `useRunnerHost` in every panel suite would couple
 * each of them to the scope's internals and break them all again the next time
 * the scope grows a data source.
 *
 * Lives outside `__tests__/` so suites in sibling directories can import it
 * without reaching into another folder's test-only tree.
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
 * NOTE ON THE DEFAULT SHAPE: `status: "following"` with `client: null` is not a
 * state production can reach — `following` means the ambient client IS the
 * scoped host's, so it is never null there. It is the default here because
 * panel suites mock their own host hooks and never read `scope.client`, so
 * supplying a real `HostClient` would be ceremony with no assertion behind it.
 *
 * The consequence is that NO panel suite proves the status/client pairing.
 * That pairing is the safety contract, so it is covered where it is actually
 * derived — see `__tests__/use-host-scope-status.test.ts` — rather than being
 * implied by a fixture that cannot fail.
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
    // The default status FOLLOWS the host rather than being pinned. Pinning it
    // to "following" meant `host: null` produced a scope claiming to follow a
    // host that does not exist — a state production cannot reach — and panels
    // tested against it took branches they never take in the app.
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
 * What `useScopedHostBinding` returns for `scope`, reduced to the one field a
 * suite can observe, for suites that mock that hook.
 *
 * PRODUCTION'S SHAPE, arm for arm: `ready` names the scope's host, `following`
 * names NO host (`hostId: null`, so the subtree tracks the effective host),
 * and every other status is `null`. A mock that gave `following` the scope's
 * host id hid a defect: the Auto mode gate compared a held binding's `hostId`
 * with the scope's, which never matches in `following` - the default - and
 * two suites stayed green because their mock named a host production never
 * names there.
 */
export function scopedHostBindingFixture(
  scope: HostScope,
): { readonly hostId: string | null } | null {
  if (scope.status === "following") return { hostId: null };
  if (scope.status === "ready") return { hostId: scope.hostId };
  return null;
}

/**
 * A resolved `HostOptions` for suites that render a picker but are not about
 * the host LIST.
 *
 * It exists because unifying the pickers moved every surface from a narrow,
 * easily-stubbed directory query onto `useHostOptions`, which composes five
 * hooks (the runner host, the local service snapshot, the installed record,
 * both list queries). A suite that used to stub one hook now
 * has to stand up all of them — so it mocks at THIS boundary instead, exactly
 * as the panel suites mock `useHostScope` rather than its internals.
 *
 * A suite whose subject IS the merge belongs in `host-scope-model`'s tests,
 * where the real builder runs: a test that supplies this fixture can only
 * prove what the picker does with a list, never that the list is right.
 */
export function hostOptionsFixture(
  overrides: Partial<HostOptions>,
): HostOptions {
  const hosts = overrides.hosts ?? [
    hostScopeOptionFixture({ hostId: "host-a" }),
  ];
  const isLoading = overrides.isLoading ?? false;
  const listsResolved = overrides.listsResolved ?? !isLoading;
  const listsFailed = overrides.listsFailed ?? false;
  const retryLists = overrides.retryLists ?? (() => undefined);
  const defaultSource: HostListSourceState = {
    hasData: listsResolved && !listsFailed,
    isError: listsFailed,
    isPending: !listsResolved && !listsFailed,
    fetching: isLoading,
    retrying: listsFailed && isLoading,
    errorCount: listsFailed ? 1 : 0,
    retry: retryLists,
  };
  return {
    hosts,
    readHosts: () => hosts,
    isLoading,
    directoryResolved: true,
    directoryFailed: false,
    listsResolved,
    listsFailed,
    listSources: {
      directory: defaultSource,
      registry: defaultSource,
      sandboxList: defaultSource,
    },
    retryLists,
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
