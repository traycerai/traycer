/**
 * The GUI directory service builds plain rows for the picker and includes
 * endpoints for per-request WebSocket dials.
 *
 * Local vs remote vs pool kinds
 *   Local loopback, remote relay and direct pool wss: connections use
 *   the same versioned RPC contract (see `remote-path.ts`).
 *   Build the pool from trusted config via {@link poolHostDirectoryEntry}.
 *   Never let a registry row claim that kind. Neither the picker nor the
 *   selection authority may select the pool.
 */

import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";

export type HostKind = "local" | "remote" | "mock" | "pool";

/**
 * The shell can keep reporting available through a missed probe. Busy
 * means the endpoint missed a probe without evidence of death or PID reuse.
 * Process identity may be uncertain. Keep dialing and retain the session
 * because renderer RPCs may still succeed. Degrade only the badge.
 *
 * The directory uses {@link isHostReachable} to mark a busy host dialable.
 * A missed probe alone cannot justify locking a chat or offering cloning.
 */
export type HostAvailability = "available" | "busy" | "unavailable";

/**
 * The subset a host that EXISTS can report. Absence is carried by the entry
 * being missing (or by `unavailable`), never by a live snapshot - so every
 * shell-published local-host snapshot is one of these two.
 */
export type LiveHostAvailability = Exclude<HostAvailability, "unavailable">;

/**
 * A missed probe alone leaves the live host's endpoint dialable.
 * Use this projection instead of testing for an immediate probe response.
 */
export function isHostReachable(status: HostAvailability): boolean {
  return status !== "unavailable";
}

/**
 * Use dialability for transport and endpoint construction. A blocked
 * dial does not prove a host is offline. For user-facing decisions use
 * `useHostReachability` or the reason from `hostUnavailability` in
 * `remote-fetcher.ts` to avoid displacing live sessions.
 */
export type HostTransportDialability = "dialable" | "not-dialable";

export interface HostDirectoryEntry {
  /** Time of the original authorized observation, including retained display. */
  readonly observedAt?: number;
  /** Retained display with no admission, route or connectivity evidence. */
  readonly withheld?: true;
  /**
   * Names this person's access to a remote computer. It changes once that
   * access ended, also when the very same row comes back. Absent on a local
   * computer and where no listing is kept. See `hostGrantKey`.
   */
  readonly access?: number;
  readonly hostId: string;
  readonly label: string;
  readonly kind: HostKind;
  readonly websocketUrl: string | null;
  readonly version: string | null;
  readonly transportDialability: HostTransportDialability;
  /** The registry's owner, independent of how this client reaches the host. */
  readonly owner?: HostOwnerPrincipal | null;
}

export interface LocalHostDirectoryEntry extends HostDirectoryEntry {
  readonly kind: "local";
  readonly owner: HostOwnerPrincipal | null;
}

/** A directory entry for the server pool. See {@link poolHostDirectoryEntry}. */
export interface PoolHostDirectoryEntry extends HostDirectoryEntry {
  readonly kind: "pool";
}

/**
 * The pool's host id. Not a registry id and never one: registry ids are
 * UUIDs, so this cannot name a machine.
 */
export const POOL_HOST_ID = "pool";

/** What a surface calls the server pool. */
export const POOL_HOST_LABEL = "Traycer cloud";

export function isPoolHostDirectoryEntry(
  entry: HostDirectoryEntry,
): entry is PoolHostDirectoryEntry {
  return entry.kind === "pool";
}

/**
 * The pool's directory entry, synthesized from the pool address this build
 * was configured with for its environment, or `null` when it has none.
 *
 * The ONLY constructor of a pool entry. Its inputs are the app's own baked
 * configuration, so the kind - which decides what credential a session
 * presents, before any byte is exchanged - is never a claim a peer made.
 */
export function poolHostDirectoryEntry(
  poolUrl: string | null,
): PoolHostDirectoryEntry | null {
  if (poolUrl === null || poolUrl.length === 0) {
    return null;
  }
  return {
    hostId: POOL_HOST_ID,
    label: POOL_HOST_LABEL,
    kind: "pool",
    websocketUrl: poolUrl,
    version: null,
    transportDialability: "dialable",
  };
}
