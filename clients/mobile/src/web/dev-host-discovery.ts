import {
  hostListItemToDirectoryEntry,
  directoryFleetRoute,
  isRemoteHostDirectoryEntry,
  type HostListFetchResult,
  type RemoteHostFetcher,
  type RemoteHostFetchOutcome,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { FleetHostRow } from "../mobile-runner-host";
import type { ListedHostKey } from "../phone-listings";

// The baked dev host captures the port as of Vite startup, which goes stale
// whenever the dev host restarts; the dev-server endpoint re-reads the host's
// pid.json per request, so each directory refresh gets the live port.
// BROWSER-TESTING SCAFFOLDING (dev entry only): a shipped build carries no
// `devHost` and uses real remote-host discovery instead (see below).
export function buildDevHostFetcher(
  devHost: TraycerMobileDevHost,
): () => Promise<RemoteHostFetchOutcome> {
  // The baked config predates the directory's dialability field; the dev
  // host is a loopback WebSocket, which is the definition of dialable.
  const bakedHost: RemoteHostFetchOutcome = {
    kind: "hosts",
    entries: [{ ...devHost.host, transportDialability: "dialable" }],
  };
  return async () => {
    try {
      const response = await fetch(devHost.devHostPath);
      if (!response.ok) return bakedHost;
      const parsed: unknown = await response.json();
      if (parsed === null || typeof parsed !== "object") return bakedHost;
      const record = parsed as Record<string, unknown>;
      const { hostId, version, websocketUrl } = record;
      if (
        typeof hostId !== "string" ||
        typeof version !== "string" ||
        typeof websocketUrl !== "string"
      ) {
        return bakedHost;
      }
      return {
        kind: "hosts",
        entries: [
          {
            ...devHost.host,
            hostId,
            version,
            websocketUrl,
            transportDialability: "dialable",
          },
        ],
      };
    } catch {
      // The baked entry, not `failed`: this scaffolding's whole point is that
      // the dev host is reachable at a known port even when the pid re-read
      // misses.
      return bakedHost;
    }
  };
}

/** A stored sign-in: the bearer, and the account it belongs to. */
export interface DevHostSignIn {
  readonly bearerToken: string;
  readonly accountId: string;
}

/**
 * The last successful registry read, kept for the account that made it. One
 * per dev entry, shared by the directory and the fleet reads.
 */
export interface DevHostRegistryMemory {
  last: {
    readonly accountId: string;
    readonly entries: readonly HostDirectoryEntry[];
  } | null;
}

export function createDevHostRegistryMemory(): DevHostRegistryMemory {
  return { last: null };
}

/** Where the dev entry's discovery reads the account's host registry. */
export interface DevHostRegistrySource {
  /** The stored sign-in, or `null` while signed out. */
  readonly signIn: () => Promise<DevHostSignIn | null>;
  /** Reads the registry under that bearer. */
  readonly listRegisteredHosts: (
    bearerToken: string,
  ) => Promise<HostListFetchResult>;
  /** The relay every remote entry is dialed through. */
  readonly relayBaseUrl: string;
  /** Whether the newest listing still admits a computer under these keys. */
  readonly admits: (hostId: string, key: ListedHostKey) => boolean;
  readonly memory: DevHostRegistryMemory;
}

/**
 * The dev entry's directory discovery: the loopback dev host ADDED to the
 * account's registry hosts, never in place of them. Replacing them left every
 * account host - a connectable sandbox included - without a directory entry, so
 * no picker could select it.
 *
 * Signed out (or no stored sign-in) it is the dev host alone, as before. The
 * dev host's own registry twin is dropped: the loopback entry is the one the
 * browser dials.
 */
export function buildDevHostDiscovery(
  devHostFetch: () => Promise<RemoteHostFetchOutcome>,
  registry: DevHostRegistrySource,
): RemoteHostFetcher {
  return async (era) => {
    if (era.identity === null) return devHostFetch();
    return readDevHostDiscovery(devHostFetch, registry);
  };
}

/**
 * One discovery read, for the directory (behind its era check above) and for
 * the selection fleet (whose caller fences the account itself).
 *
 * If the registry fails, keep fresh dev entries and the account's last
 * good rows only if both account and bearer still match.
 */
export async function readDevHostDiscovery(
  devHostFetch: () => Promise<RemoteHostFetchOutcome>,
  registry: DevHostRegistrySource,
): Promise<RemoteHostFetchOutcome> {
  const dev = await devHostFetch();
  const signIn = await registry.signIn();
  if (signIn === null) return dev;
  const devEntries = dev.kind === "hosts" ? dev.entries : [];
  const listed = await registry.listRegisteredHosts(signIn.bearerToken);
  const current = await registry.signIn();
  if (
    current === null ||
    current.accountId !== signIn.accountId ||
    current.bearerToken !== signIn.bearerToken
  )
    return { kind: "not-asked" };
  if (listed.kind !== "ok") {
    const last = registry.memory.last;
    const retained =
      last !== null && last.accountId === signIn.accountId
        ? last.entries.filter(
            (entry) =>
              isRemoteHostDirectoryEntry(entry) &&
              registry.admits(entry.hostId, entry),
          )
        : [];
    return { kind: "hosts", entries: [...devEntries, ...retained] };
  }
  const devHostIds = new Set(devEntries.map((entry) => entry.hostId));
  const entries = listed.response.hosts
    .filter((item) => !devHostIds.has(item.hostId))
    .map((item) => hostListItemToDirectoryEntry(item, registry.relayBaseUrl));
  registry.memory.last = { accountId: signIn.accountId, entries };
  return { kind: "hosts", entries: [...devEntries, ...entries] };
}

/**
 * The selection fleet mirrors the directory. Only a remote entry can
 * carry sandbox details.
 */
export function fleetRowsOf(
  outcome: RemoteHostFetchOutcome,
): readonly FleetHostRow[] | null {
  return outcome.kind === "hosts"
    ? outcome.entries.map((entry) => ({
        hostId: entry.hostId,
        ...(isRemoteHostDirectoryEntry(entry)
          ? {
              hostKey: {
                publicKey: entry.publicKey,
                pqPublicKey: entry.pqPublicKey,
                registrationRevision: entry.registrationRevision,
              },
            }
          : {}),
        sandbox: isRemoteHostDirectoryEntry(entry) && entry.sandbox !== null,
        teamOwned: entry.owner?.kind === "team",
        route: directoryFleetRoute(entry),
      }))
    : null;
}
