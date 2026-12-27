import { useEffect } from "react";
import { vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useMutation } from "@tanstack/react-query";
import type { HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";
import {
  HostClient,
  type IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  HostAvailableSnapshot,
  HostControllerStatus,
  HostInstalledRecord,
  HostRegistryUpdateState,
  HostRestartRequestResult,
  IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import { runnerMutationKeys } from "@/lib/query-keys/runner-mutation-keys";
import type { HostIdentity } from "@traycer/protocol/host/identity/index";
import type {
  HostAvailableManifest,
  HostGetInstallationInfoResponseV11,
} from "@traycer/protocol/host/maintenance/index";
import type {
  HostInstallRecord,
  HostStagedRecord,
} from "@traycer/protocol/config/installation-records";
import type {
  HostBusyBreakdownV2,
  HostStatusInstall,
  HostStatusStoreFormats,
  HostStatusUpdateOperationV2,
} from "@traycer/protocol/host/status/index";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

/**
 * The Overview's whole RPC surface, over one in-memory `HostClient`.
 *
 * Mirrors `buildConfigHostFixture` (`host-config-rpc-test-support.ts`): a real
 * `HostClient` wired to an in-memory messenger, so writes exercise the real
 * `useHostQuery`/`useHostMutation` wiring rather than a hand-rolled stub. Every
 * handler is overridable per-call via `overrideHandlers`, which is how the
 * arm-time-capture suite parks a mutation on a promise it resolves by hand.
 */
export interface OverviewHostFixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  /** The identity this fixture is currently answering `host.identity.get` with. */
  readonly identity: () => HostIdentity;
  /** How many times `host.identity.set` was answered by this fixture. */
  readonly identitySetCalls: () => number;
  /** How many times `host.restart` was answered by this fixture. */
  readonly restartCalls: () => number;
  /** Every `transitionId` a `host.restart` request carried, in call order. */
  readonly restartTransitionIds: () => readonly string[];
  /** How many times `host.status` was answered — the released-floor method. */
  readonly hostStatusCalls: () => number;
  /** Every method this fixture's host was asked, in call order. */
  readonly requestedMethods: () => readonly string[];
}

export function hostUpdateAttempt(
  overrides: Partial<Extract<HostStatusUpdateOperationV2, { kind: "attempt" }>>,
): HostStatusUpdateOperationV2 {
  return {
    kind: "attempt",
    attemptId: "a1",
    generation: 1,
    sequence: 1,
    targetVersion: "1.6.0",
    trigger: "manual",
    phase: "preparing",
    execution: "active",
    continuation: null,
    progress: null,
    liveness: "active",
    livenessCause: null,
    busySessionCount: null,
    busyBreakdown: null,
    error: null,
    ...overrides,
  };
}

export function hostInstallRecord(
  version: string,
  runtimeVersion: string | null,
): HostInstallRecord {
  return {
    installId: "install-1",
    version,
    runtimeVersion,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-08-10T00:00:00Z",
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-08-10T00:00:00Z",
    signatureKeyId: "key-1",
    sizeBytes: 1024,
    executablePath: `/tmp/traycer/${version}/host`,
    executableSha256: "b".repeat(64),
  };
}

export function hostStagedRecord(version: string): HostStagedRecord {
  return {
    schemaVersion: 1,
    stageId: null,
    version,
    runtimeVersion: null,
    archiveSha256: "a".repeat(64),
    sizeBytes: 1024,
    source: { kind: "registry", value: version },
    signatureKeyId: "key-1",
    signatureVerifiedAt: "2026-08-10T00:00:00Z",
    executablePath: `/tmp/traycer/${version}/host`,
    platform: "darwin",
    arch: "arm64",
    executableSha256: "b".repeat(64),
  };
}

export function managedHostInstallation(
  install: HostInstallRecord,
  staged: HostStagedRecord | null,
): HostGetInstallationInfoResponseV11 {
  return {
    status: "managed",
    installRecord: install,
    stagedRecord: staged,
    cliManifest: null,
  };
}

export function parkedHostStatus(
  updateOperation: HostStatusUpdateOperationV2,
  busy: boolean,
  busySessionCount: number,
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return {
    ready: true,
    hostVersion: "1.5.0",
    protocolVersion: { major: 1, minor: 6 },
    busy,
    busySessionCount,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation,
    updateTransaction: {
      recordSchemaVersion: 2,
      authority: "attempt",
    },
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

/**
 * Open the Overview card's `⋯` menu and wait for its items to mount.
 *
 * Restart, Run doctor, Reset name and Copy host ID moved off a footer verb bar
 * into this menu, so none of those test ids exists in the tree until it is
 * open. Two ways to get this wrong, both of which fail as "element not found"
 * and read like the control was DELETED rather than merely not yet mounted:
 *
 *  - Radix's trigger opens on POINTERDOWN, not click. `fireEvent.click` on it
 *    silently does nothing.
 *  - The menu portals asynchronously, so the item lookup has to be awaited.
 *
 * Awaiting `host-overview-restart` here is what makes a caller's subsequent
 * `getByTestId` safe.
 */
export async function openHostOverviewMenu(): Promise<void> {
  await openHostHeaderMenu();
  await screen.findByTestId("host-overview-restart");
}

/** The same menu on a host that can't be asked: it has no Restart to await. */
export async function openHostHeaderMenu(): Promise<HTMLElement> {
  fireEvent.pointerDown(await screen.findByTestId("host-overview-menu"), {
    button: 0,
  });
  return screen.findByRole("menu");
}

/**
 * Mounts nothing and fires one host-restart mutation on demand, under the
 * SAME mutation key the Overview's own restart button uses.
 *
 * Shared by the doctor-fixes and local-bridge-routes suites: both pin
 * how the panel reacts to a restart that some OTHER surface started (the
 * pending flag, the disabled states), so the trigger has to be an outside
 * component publishing on `runnerMutationKeys.hostRestart()` rather than a
 * click on the panel itself.
 */
export function ExternalHostRestartTrigger(props: {
  readonly mutationFn: () => Promise<HostRestartRequestResult>;
  readonly onReady: (mutate: () => void) => void;
}): null {
  const { mutate } = useMutation({
    mutationKey: runnerMutationKeys.hostRestart(),
    mutationFn: props.mutationFn,
  });
  const { onReady } = props;
  useEffect(() => {
    onReady(() => {
      mutate();
    });
  }, [mutate, onReady]);
  return null;
}

/**
 * Select one of the Overview's tabs and wait for its pane to become active.
 *
 * The auto-update switch, the version picker and the OS service controls now
 * live directly on the Updates and Installation tabs, shown open, rather than
 * behind a collapsed "Advanced" disclosure. Radix's `TabsTrigger` activates on
 * MOUSEDOWN, not click — `fireEvent.click` alone does nothing — so this fires
 * a `mousedown` the way the `⋯` menu trigger above needs a `pointerdown`.
 *
 * Settled on the pane's own `data-state`, not on its presence: Radix wraps
 * `TabsContent` in a `Presence`, so the pane's element (and its `data-testid`)
 * exists for every tab as soon as the bar renders, active or not — only an
 * INACTIVE, never-visited pane's own children are unmounted. A caller that
 * waited on `findByTestId` alone would resolve before the switch actually
 * happened, the same "looks settled, isn't" trap the `⋯` menu helper's own
 * comment warns about for a menu item.
 */
export type SelectableHostOverviewTab =
  | HostOverviewTab
  | "installation"
  | "secrets"
  | "costs";

export async function selectHostOverviewTab(
  tab: SelectableHostOverviewTab,
): Promise<void> {
  const resolvedTab: HostOverviewTab =
    tab === "installation" || tab === "secrets" || tab === "costs"
      ? "overview"
      : tab;
  const trigger = await screen.findByTestId(`host-overview-tab-${resolvedTab}`);
  fireEvent.mouseDown(trigger, { button: 0 });
  await waitFor(() => {
    const pane = screen.getByTestId(`host-overview-tab-panel-${resolvedTab}`);
    if (pane.getAttribute("data-state") !== "active") {
      throw new Error(`tab "${resolvedTab}" did not become active`);
    }
  });
}

export function buildOverviewHostFixture(options: {
  readonly hostId: string;
  readonly isLocalMachine: boolean;
  readonly effectiveName?: string;
  readonly customName?: string | null;
  readonly systemName?: string;
  readonly hostVersion?: string;
  readonly busy?: boolean;
  readonly busySessionCount?: number;
  readonly busyBreakdown?: HostBusyBreakdownV2 | null;
  readonly storeFormats?: HostStatusStoreFormats | null;
  /** `host.status@1.5`'s install report; `null` (the default) is "not reported". */
  readonly install?: HostStatusInstall | null;
  /**
   * `host.status@1.10`'s answer to who owns this host's version; `null` (the
   * default) is a host that predates the field.
   */
  readonly updatesExternallyManaged?: boolean | null;
  readonly installation?: HostGetInstallationInfoResponseV11;
  /**
   * Replaces (rather than merges into) individual method handlers after the
   * defaults are built — for a test that needs a pending/erroring RPC, or a
   * non-default outcome such as a busy restart or an externally-managed
   * update.
   */
  readonly overrideHandlers?: MockHandlerMap<HostRpcRegistry>;
  /**
   * Wired into the fixture's `HostClient` so a test can fire
   * `notifyHostAvailabilityRecovered` against the real query-invalidation
   * port. Omitted, the invalidator is a no-op (every other Overview suite).
   */
  readonly invalidator?: IHostQueryInvalidator;
}): OverviewHostFixture {
  let identity: HostIdentity = {
    systemName: options.systemName ?? options.hostId,
    customName: options.customName ?? null,
    effectiveName: options.effectiveName ?? options.hostId,
  };
  let hostStatusCalls = 0;
  let restartCalls = 0;
  let identitySetCalls = 0;
  const restartTransitionIds: string[] = [];

  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "host.status": () => {
      hostStatusCalls += 1;
      return {
        ready: true,
        hostVersion: options.hostVersion ?? "1.5.0",
        protocolVersion: {
          major: 1,
          minor: options.busyBreakdown === undefined ? 1 : 2,
        },
        busy: options.busy ?? false,
        busySessionCount: options.busySessionCount ?? 0,
        updateProgress: null,
        busyBreakdown: options.busyBreakdown ?? null,
        // `null` = this fixture's host did not report the durable attempt,
        // which is exactly what host.status@1.2-and-older peers send.
        updateOperation: null,
        updateTransaction: null,
        storeFormats: options.storeFormats ?? null,
        install: options.install ?? null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: options.updatesExternallyManaged ?? null,
        previousExit: null,
        recordsHub: false,
      };
    },
    "host.identity.get": () => ({ ...identity }),
    "host.identity.set": (req) => {
      identitySetCalls += 1;
      identity = {
        ...identity,
        customName: req.customName,
        effectiveName: req.customName ?? identity.systemName,
      };
      return { ...identity };
    },
    "host.getInstallationInfo": () =>
      options.installation ?? { status: "unmanaged" as const },
    "host.restart": (req) => {
      restartCalls += 1;
      restartTransitionIds.push(req.transitionId);
      return { outcome: "accepted" as const };
    },
    "host.doctor": () => ({
      status: "ok" as const,
      issues: [],
      triviallyGreenIssueCodes: [],
    }),
    "host.update.check": () => ({
      outcome: "ok" as const,
      effectiveIncludePreReleases: false,
      includePreReleasesSource: "stable-default" as const,
      manifest: {
        schemaVersion: 1 as const,
        generatedAt: "2026-08-12T00:00:00Z",
        latest: options.hostVersion ?? "1.5.0",
        versions: [],
      },
    }),
    "host.update.install": () => ({
      outcome: "accepted" as const,
      attemptId: null,
    }),
    // Answered by default so the Installation tab's OS service section
    // renders its normal shape. Left unanswered, the query rejects and every
    // suite that opens Installation would read the "couldn't be read" copy — a
    // fixture gap that would look like a product state.
    "host.service.status": () => ({
      outcome: "ok" as const,
      state: "running" as const,
      label: "ai.traycer.host",
      manifestPath: "/tmp/ai.traycer.host.plist",
    }),
    "host.service.register": () => ({ outcome: "ok" as const }),
    "host.service.deregister": () => ({ outcome: "accepted" as const }),
    "diagnostics.logs.tail": () => ({
      status: "available" as const,
      target: "host" as const,
      path: "/tmp/host.log",
      lines: [],
      truncated: false,
    }),
  };

  const entry: HostDirectoryEntry = {
    hostId: options.hostId,
    label: options.hostId,
    kind: options.isLocalMachine ? "local" : "remote",
    websocketUrl: options.isLocalMachine
      ? "ws://127.0.0.1:0"
      : "wss://mock-remote.invalid/rpc",
    version: options.hostVersion ?? "1.5.0",
    transportDialability: "dialable",
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${options.hostId}`,
    handlers: { ...handlers, ...options.overrideHandlers },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: options.invalidator ?? {
      invalidateHostScope: () => undefined,
    },
    schedulingPolicy: hostRpcSchedulingPolicy,
    // REQUIRED for the requester below: `captureAuthority` re-resolves a
    // requester's entry against the live directory and refuses one it cannot
    // find. `bind()` used to satisfy that lookup through the client's own
    // slot-reading fallback.
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger,
  });

  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );

  return {
    // A requester pinned to this fixture's host, where `bind()` used to put
    // the same host in the client's slot. The EXPORTED SHAPE is unchanged - a
    // requester is a `HostClient<HostRpcRegistry>` and forwards every request
    // to the spine below, so the per-fixture RPC counters this module hands
    // out keep counting the same calls.
    client: client.createRequester(entry),
    hostId: options.hostId,
    identity: () => identity,
    identitySetCalls: () => identitySetCalls,
    restartCalls: () => restartCalls,
    restartTransitionIds: () => [...restartTransitionIds],
    hostStatusCalls: () => hostStatusCalls,
    requestedMethods: () => messenger.calls.map((call) => call.method),
  };
}

export const NOT_INSTALLED_CONTROLLER_STATUS: HostControllerStatus = {
  download: null,
  mutation: null,
  installedVersion: null,
  latestVersion: null,
  stagedVersion: null,
  installedRuntimeVersion: null,
  runningRuntimeVersion: null,
  updateReady: false,
  activation: "unavailable",
  reachable: false,
  localAttempt: null,
  removedByUser: false,
  checkedAt: "2026-08-12T00:00:00Z",
  lastEnsureFailure: null,
  updateDeferral: null,
};

/**
 * The local CLI bridge (`IHostManagement`) for the recovery-console suite.
 *
 * Mirrors `makeManagement` in `host-settings-panel-mutations.test.tsx` (read
 * for the pattern, not imported — that file is owned by another concurrent
 * writer). Every method is stubbed with a benign default so the recovery
 * console can mount without every query rejecting; `installedRecord` is the
 * one override that matters for these tests, since `deriveStatus` reads it to
 * tell "stopped" (a record exists) from "not installed" (`null`).
 */
export function buildOverviewManagement(
  overrides: Partial<IHostManagement>,
): IHostManagement {
  const notImplemented = (method: string) => (): Promise<never> =>
    Promise.reject(new Error(`${method} not implemented in mock`));
  return {
    getHostControllerStatus: vi.fn(() =>
      Promise.resolve(NOT_INSTALLED_CONTROLLER_STATUS),
    ),
    convergeReady: vi.fn(notImplemented("convergeReady")),
    applyStaged: vi.fn(notImplemented("applyStaged")),
    activateInstalled: vi.fn(notImplemented("activateInstalled")),
    installVersion: vi.fn(notImplemented("installVersion")),
    uninstallHost: vi.fn(notImplemented("uninstallHost")),
    uninstallTraycer: vi.fn(notImplemented("uninstallTraycer")),
    getRemovalState: vi.fn(() => Promise.resolve({ removedByUser: false })),
    clearRemoval: vi.fn(() => Promise.resolve()),
    restartHost: vi.fn(() => Promise.resolve({ kind: "restarted" as const })),
    getHostLogs: vi.fn(() => Promise.resolve({ path: null, tail: "" })),
    runDoctor: vi.fn((_input: { readonly expectedHostId: string }) =>
      Promise.resolve({ issues: [], ranAt: "2026-08-12T00:00:00Z" }),
    ),
    availableVersions: vi.fn(() =>
      Promise.resolve<HostAvailableSnapshot>({
        generatedAt: "2026-08-12T00:00:00Z",
        latest: "1.5.0",
        platformKey: "darwin-arm64",
        manifestUrl: "",
        versions: [],
      }),
    ),
    installedRecord: vi.fn(() => Promise.resolve(null)),
    registerService: vi.fn(notImplemented("registerService")),
    deregisterService: vi.fn(() => Promise.resolve()),
    registryCheck: vi.fn(() =>
      Promise.resolve<HostRegistryUpdateState>({
        checkedAt: null,
        latestVersion: null,
        installedVersion: null,
        updateAvailable: false,
        reachable: false,
        errorMessage: null,
      }),
    ),
    freePortAndRestart: vi.fn((input) => Promise.resolve(input)),
    runDoctorRepairQueued: vi.fn(() =>
      Promise.resolve({ kind: "applied" as const }),
    ),
    freePortAndRestartIfIdle: vi.fn((_input) =>
      Promise.resolve({
        kind: "dispatched" as const,
        outcome: { kind: "ok" as const, value: null },
      }),
    ),
    cliManifest: vi.fn(() => Promise.resolve(null)),
    restartHostIfIdle: vi.fn(notImplemented("restartHostIfIdle")),
    restartHostServiceIfHostIdle: vi.fn(
      notImplemented("restartHostServiceIfHostIdle"),
    ),
    runDoctorRepairIfIdle: vi.fn(notImplemented("runDoctorRepairIfIdle")),
    getHostName: vi.fn(() =>
      Promise.resolve({
        systemName: "recovery-host",
        customName: null,
        effectiveName: "recovery-host",
      }),
    ),
    setHostName: vi.fn((input: { readonly customName: string | null }) =>
      Promise.resolve({
        systemName: "recovery-host",
        customName: input.customName,
        effectiveName: input.customName ?? "recovery-host",
      }),
    ),
    // Spread LAST, over the whole interface rather than field by field. The
    // old shape admitted exactly two overridable methods, so a test needing a
    // third had to edit this shared fixture - which every other suite then
    // inherits.
    ...overrides,
  };
}

export function makeInstalledRecord(version: string): HostInstalledRecord {
  return {
    version,
    installedAt: "2026-08-10T00:00:00Z",
    executablePath: `/tmp/traycer/${version}/host`,
    source: { kind: "registry", value: version },
    archiveSha256: "abc",
    signatureKeyId: "key",
    sizeBytes: 1024,
    signatureVerifiedAt: "2026-08-10T00:00:00Z",
    platform: "darwin",
    arch: "arm64",
  };
}

/**
 * A `host.update.check` manifest carrying one installable version.
 *
 * `versions` is what the Overview's list renders, so a suite that stubs the
 * check with an EMPTY array has no Install row to click — which is how four
 * install-path tests stopped reaching the RPC they were about the moment the
 * single "Update to v…" button became a list.
 *
 * `platforms` deliberately holds exactly ONE key, matching what a current CLI
 * emits: `host available --json` projects every entry to
 * `currentHostPlatformKey()` before printing it, and the client takes a sole
 * key as the host's own answer rather than re-deriving one.
 */
export function updateCheckManifest(version: string): HostAvailableManifest {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-12T00:00:00Z",
    latest: version,
    versions: [
      {
        version,
        releasedAt: "2026-08-12T00:00:00Z",
        releaseNotesUrl: "https://example.invalid/notes",
        yanked: false,
        deprecationReason: null,
        requiredCliVersion: null,
        platforms: {
          "darwin-arm64": {
            available: true,
            unavailableReason: null,
            url: "https://example.invalid/host.tar.gz",
            sizeBytes: 1024,
            sha256: "a".repeat(64),
            signatureUrl: "https://example.invalid/host.tar.gz.minisig",
            signatureAlgorithm: "minisign",
            publicKeyId: "key-1",
          },
        },
      },
    ],
  };
}

/**
 * The slice of a host binding's directory the Overview's hooks read. The
 * entry reads answer nothing and the lists are empty: the shapes the suites'
 * own binding mocks declare, so the fixture slots into each of them.
 */
export interface OverviewHostDirectory {
  readonly findById: (hostId: string) => HostDirectoryEntry | null;
  readonly getLocalEntry: () => null;
  readonly getLocalHostId: () => string | null;
  readonly list: () => Promise<readonly []>;
  readonly onChange: (listener: () => void) => {
    readonly dispose: () => void;
  };
  readonly refresh: () => Promise<readonly []>;
}

export function overviewHostDirectoryFixture(): OverviewHostDirectory {
  return {
    findById: (_hostId: string): HostDirectoryEntry | null => null,
    getLocalEntry: () => null,
    getLocalHostId: (): string | null => null,
    list: () => Promise.resolve([] as const),
    onChange: () => ({ dispose: () => undefined }),
    refresh: () => Promise.resolve([] as const),
  };
}
