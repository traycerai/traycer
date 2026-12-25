import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxSummariesPending,
  sandboxSummariesUnread,
} from "@/components/settings/host-scope/host-scope-status";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import {
  fetchRegisteredHostsViaHttpWithSignal,
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistry,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ComputerClient } from "../../client";
import { environment } from "../../ui/auth/environment";
import type { AccountReads } from "../../ui/settings/accountReads";
import { whileForeground } from "./foreground";
import { createPlane, type Plane } from "./plane";
import { homeOf, linkOf } from "./rpc";

/** The reference's `HOST_DIRECTORY_REFRESH_POLL_MS`: the registry has no push. */
const REFRESH_MS = 60_000;

const NO_HOSTS: readonly HostScopeOption[] = [];

export interface HostsSnapshot {
  /** Every computer and sandbox the account can see, in the picker's order. */
  readonly hosts: readonly HostScopeOption[];
  readonly status: "loading" | "ready" | "failed";
  /** Whether sandbox prices and waits have been read. The rows never wait. */
  readonly sandboxes: "pending" | "read" | "failed";
  /** The computer this phone is connected to. */
  readonly servingHostId: string | null;
  readonly viewerId: string | null;
}

export interface HostDirectory {
  getSnapshot(): HostsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Reads the list again now. Settles once the rows are current or failed. */
  refresh(): Promise<void>;
  /** A connection to that computer, opened on first use. */
  clientFor(hostId: string): Promise<ComputerClient>;
}

/** What the account service last said, shared by every connected computer. */
interface Registry {
  readonly items: readonly HostListItem[] | null;
  readonly entries: readonly RemoteHostDirectoryEntry[];
  readonly failed: boolean;
  readonly sandboxes: readonly SandboxSummary[] | null;
  readonly sandboxesAnswered: boolean;
  readonly sandboxesFailed: boolean;
}

const EMPTY_REGISTRY: Registry = {
  items: null,
  entries: [],
  failed: false,
  sandboxes: null,
  sandboxesAnswered: false,
  sandboxesFailed: false,
};

interface RegistryPlane extends Plane<Registry> {
  refresh(): Promise<void>;
}

/** Keyed by the sign-in's lifetime, so signing out drops the list with it. */
const registries = new WeakMap<AbortSignal, RegistryPlane>();

function createRegistry(
  account: AccountReads,
  token: () => string | null,
): RegistryPlane {
  let reading: Promise<void> | null = null;

  async function readHosts(): Promise<void> {
    const bearer = token();
    if (bearer === null) return;
    const result = await fetchRegisteredHostsViaHttpWithSignal(
      account.authnBaseUrl,
      bearer,
      account.signal,
    );
    if (account.signal.aborted) return;
    if (result.kind !== "ok") {
      plane.set({ ...plane.get(), failed: true });
      return;
    }
    const items = result.response.hosts;
    plane.set({
      ...plane.get(),
      items,
      entries: items.map((item) =>
        hostListItemToDirectoryEntry(item, environment.relayBaseUrl),
      ),
      failed: false,
    });
  }

  async function readSandboxes(): Promise<void> {
    const result = await account.sandboxes().catch(() => null);
    if (account.signal.aborted) return;
    const ok = result !== null && result.kind === "ok";
    plane.set({
      ...plane.get(),
      sandboxes: ok ? result.response.sandboxes : plane.get().sandboxes,
      sandboxesAnswered: true,
      sandboxesFailed: !ok,
    });
  }

  function refresh(): Promise<void> {
    void readSandboxes();
    reading ??= readHosts().finally(() => {
      reading = null;
    });
    return reading;
  }

  const plane = createPlane<Registry>(EMPTY_REGISTRY, () => {
    void refresh();
    return whileForeground(() => void refresh(), REFRESH_MS);
  });
  account.signal.addEventListener(
    "abort",
    () => {
      resetHostConnectionRegistry();
      plane.set(EMPTY_REGISTRY);
    },
    { once: true },
  );
  // Shared code names a computer, or checks it, by this list.
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        plane.get().entries.find((entry) => entry.hostId === hostId) ?? null,
      onDirectoryChanged: (listener) => ({
        dispose: plane.subscribe(listener),
      }),
    },
    leases: null,
  });
  return { ...plane, refresh };
}

function registryOf(
  account: AccountReads,
  link: ComputerClient["account"],
): RegistryPlane {
  const held = registries.get(account.signal);
  if (held !== undefined) return held;
  const registry = createRegistry(account, () =>
    link === null ? account.bearer() : link.getBearerToken(),
  );
  registries.set(account.signal, registry);
  return registry;
}

function createDirectory(
  computer: ComputerClient,
  registry: RegistryPlane,
): HostDirectory {
  const remote = linkOf(computer);
  let last = NO_HOSTS;

  function hostsOf(read: Registry): readonly HostScopeOption[] {
    const held = new Map(last.map((host) => [host.hostId, host]));
    const next = buildHostScopeOptions({
      directory: read.entries,
      registry: read.items ?? [],
      localHostId: null,
      activeHostId: remote.hostId,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: hasReadyRemoteSession,
      leases: [],
      authorityAttached: false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: read.sandboxes,
      sandboxListFailed: read.sandboxesFailed,
      nowMs: Date.now(),
    }).map((host) => keepHeldValues(held.get(host.hostId), host));
    if (
      next.length !== last.length ||
      next.some((host, index) => host !== last[index])
    )
      last = next;
    return last;
  }

  function read(): HostsSnapshot {
    const now = registry.get();
    const hosts = hostsOf(now);
    const outcome = {
      hasData: now.sandboxes !== null,
      isError: now.sandboxesFailed,
      isPending: !now.sandboxesAnswered,
    };
    const next: HostsSnapshot = {
      hosts,
      status: statusOf(now),
      sandboxes: sandboxSummariesPending(hosts, outcome)
        ? "pending"
        : sandboxSummariesUnread(hosts, outcome)
          ? "failed"
          : "read",
      servingHostId: remote.hostId,
      viewerId: remote.userId,
    };
    return next;
  }

  const plane = createPlane<HostsSnapshot>(read(), () => {
    const update = (): void => {
      const next = read();
      const held = plane.get();
      if (
        next.hosts !== held.hosts ||
        next.status !== held.status ||
        next.sandboxes !== held.sandboxes
      )
        plane.set(next);
    };
    const stops = [
      registry.subscribe(update),
      subscribeRemoteSessionReadiness(update),
    ];
    update();
    return () => {
      for (const stop of stops) stop();
    };
  });

  return {
    getSnapshot: plane.get,
    subscribe: plane.subscribe,
    refresh: registry.refresh,
    clientFor(hostId) {
      if (hostId === remote.hostId) return Promise.resolve(computer);
      if (computer.peer === undefined)
        return Promise.reject(new Error("Reconnect to this computer."));
      return computer.peer(hostId);
    },
  };
}

function statusOf(registry: Registry): HostsSnapshot["status"] {
  if (registry.items !== null) return "ready";
  return registry.failed ? "failed" : "loading";
}

const directories = new WeakMap<ComputerClient, HostDirectory>();

/** Every computer the account can see. One list however many screens read it. */
export function hostDirectory(computer: ComputerClient): HostDirectory {
  const home = homeOf(computer);
  const held = directories.get(home);
  if (held !== undefined) return held;
  if (home.accountReads === undefined)
    throw new Error("Reconnect to this computer.");
  const directory = createDirectory(
    home,
    registryOf(home.accountReads, home.account),
  );
  directories.set(home, directory);
  return directory;
}
