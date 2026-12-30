// What `local-pick-computer-away.test.tsx` and `team-computer-drop.test.tsx`
// both stand in: the account's host lists and the host clients. Each file
// registers its own `vi.mock` calls (they are hoisted per file) and hands the
// factory to this module, so the stand-ins are written once. Nothing here
// imports a module a factory is replacing; what a stand-in needs from the
// harness is read through `hostBinding`, which the support module fills in.
import type { HostOptions } from "@/components/settings/host-scope/use-host-options";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { ServiceStatusSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostRpcRegistry } from "@/lib/host";

/** What the mocked host lists answer, and which stand-in client each computer gets. */
export const world = {
  registry: [] as HostListItem[],
  directory: [] as HostDirectoryEntry[],
  leases: [] as HostLeaseSnapshot[],
  activeHostId: null as string | null,
  /** The window's own computer; the active one when unset. */
  localHostId: null as string | null,
  /** The local host's service state, or `undefined` before it is read. */
  localService: undefined as ServiceStatusSnapshot | undefined,
  /** The local host controller is busy, as while an update is queued. */
  localHostSettingUp: false,
  clients: new Map<string, HostClient<HostRpcRegistry>>(),
  /** Built once per change so every hook sees one list. */
  options: null as HostOptions | null,
  /** A host list answered with an error. */
  listsFailed: false,
  /** The app version G's registry row reports. */
  awayAppVersion: "1.4.2",
  /** The host version floor; the shipped one admits every host. */
  minimumHostVersion: "0.0.0",
};

/** Read from the harness the stand-in `useHostClient` answers for. */
export const hostBinding: {
  useEffectiveHostId: () => string | null;
  useWindowClient: () => HostClient<HostRpcRegistry>;
  /** The sandbox list's rows, which the host list shows beside its own. */
  useSandboxRows: () => readonly SandboxSummary[] | null;
} = {
  useEffectiveHostId: () => null,
  useSandboxRows: () => null,
  useWindowClient: () => {
    throw new Error("mount the window harness first");
  },
};

export function analyticsModule(): object {
  return {
    Analytics: {
      getInstance: () => ({
        track: () => undefined,
        identify: () => undefined,
      }),
    },
    trackSettingChanged: () => undefined,
  };
}

/** A team pick reads its members through the real hook; Personal's list is stood in. */
export function hostsRunningConfigurationModule(actual: object): object {
  return {
    ...actual,
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  };
}

export function cloudChatQueriesModule(actual: object): object {
  return { ...actual, useCloudChatViewerId: () => "user-me" };
}

type RegisteredStatusesModule =
  typeof import("@/hooks/environment/use-registered-host-environment-statuses");

/**
 * The Environment dropdown reads every computer's status itself, under the
 * same query key as the Move pages' own read, so a G-addressed request could
 * not be told from the page's. It is stood in as "no answers yet".
 */
export function registeredStatusesModule(
  actual: RegisteredStatusesModule,
): RegisteredStatusesModule {
  return {
    ...actual,
    useRegisteredHostEnvironmentAnswers: () => new Map(),
    useRegisteredHostEnvironmentStatuses: () => ({
      statuses: new Map(),
      failedHostIds: new Set<string>(),
    }),
  };
}

/** The floor is read through a getter so one case can raise it. */
export function minimumHostVersionModule(actual: object): object {
  return {
    ...actual,
    get MINIMUM_HOST_VERSION(): string {
      return world.minimumHostVersion;
    },
  };
}

export async function hostOptionsModule(): Promise<object> {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { buildHostScopeOptions } =
    await import("@/components/settings/host-scope/host-scope-model");
  let shown: readonly SandboxSummary[] | null = null;
  return {
    useHostOptions: (): HostOptions => {
      const sandboxes = hostBinding.useSandboxRows();
      if (world.options === null || shown !== sandboxes) {
        shown = sandboxes;
        const hosts = buildHostScopeOptions({
          directory: world.directory,
          registry: world.registry,
          localHostId: world.localHostId ?? world.activeHostId,
          activeHostId: world.activeHostId,
          localService: world.localService,
          localPlatform: null,
          hasLiveSession: () => false,
          leases: world.leases,
          authorityAttached: true,
          localHostSettingUp: world.localHostSettingUp,
          localHostTerminalRunNote: null,
          sandboxes,
          sandboxListFailed: false,
          nowMs: Date.now(),
        });
        world.options = hostOptionsFixture({
          hosts,
          listsFailed: world.listsFailed,
        });
      }
      return world.options;
    },
  };
}

/**
 * The window's own computer answers through the ambient client; any other
 * computer through the client the test gives it. A computer with no entry
 * gets none.
 */
export function hostClientForModule(): object {
  return {
    useHostClientFor: (entry: HostDirectoryEntry | null) =>
      entry === null ? null : (world.clients.get(entry.hostId) ?? null),
  };
}

type LibHost = typeof import("@/lib/host");

export function libHostModule(actual: LibHost): object {
  return {
    ...actual,
    // Beneath a scoped binding the page's own client; otherwise the window's.
    useHostClient: () => {
      const binding = actual.useHostBinding();
      const effectiveHostId = hostBinding.useEffectiveHostId();
      if (binding !== null && binding.hostId !== null) {
        return binding.hostClient;
      }
      // The app-wide client follows the selection layer's effective host, as
      // the real hook does; with none selected it is the window's own.
      return binding !== null && effectiveHostId !== null
        ? binding.hostClient.createRequesterForHostId(effectiveHostId)
        : hostBinding.useWindowClient();
    },
  };
}
