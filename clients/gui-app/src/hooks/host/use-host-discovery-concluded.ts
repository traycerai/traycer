import { useCallback, useSyncExternalStore } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostBinding } from "@/lib/host";
import { subscribeToHostDirectory } from "@/lib/host/host-directory-subscription";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";

/**
 * Whether an attempt to read the host registry has CONCLUDED for this window.
 *
 * `HostDirectoryService.hasConcludedDiscovery()` is the whole signal: true once
 * an attempt has finished under the current identity, whatever it said, and
 * false again when a `signed-out` outcome withdraws it - the fetcher reporting
 * it had no bearer to ask WITH, which on a shell whose auth is still settling
 * is a race rather than an answer. Not a latch: it re-arms wherever the
 * observation does.
 *
 * The invariant a caller depends on: a surface that narrates ∅ before any
 * attempt has concluded reports "nobody has asked" as "no host is available".
 * The authority derives its leases from the fleet it has been given, so an
 * unanswered fleet and an account that owns no hosts are the same value - an
 * empty lease list, and therefore ∅.
 *
 * ⚠ NOT `hasSettledFleet()`. That flag is about the fleet's CONTENTS, so a
 * registry that cannot be reached never sets it, and a wait gated on it lasts
 * as long as the outage. A wait ends at the first CONCLUSION; what that
 * conclusion means is the caller's verdict to narrate, not this hook's.
 *
 * SUBSCRIBED, never derived from the directory ROWS: the rows an emit carries
 * can be deeply equal to the previous ones, so a derivation keyed on them never
 * sees the flag move. `useSyncExternalStore` rather than a subscribe-and-
 * `setState` effect, in the image of `useReactiveLocalHostId` next door - the
 * value is a boolean, so the store's own `Object.is` check is already exact,
 * and the first answer stays out of a second render pass.
 *
 * `false` before the runtime has resolved a binding: an absent directory has
 * concluded nothing. That arm cannot strand a caller that waits on this, for a
 * structural reason - `HostRuntimeProvider` renders its fallback instead of its
 * children while `binding === null`, so nothing below it exists yet, including
 * `mountSelectionAuthorityBridge`, the one writer of the authority store's
 * `attached`. A window cannot be attached and binding-less at once, which is
 * the pairing a caller gating on both would need in order to wait forever.
 */
export function useHostDiscoveryConcluded(): boolean {
  const binding = useHostBinding();
  return useDirectoryFlag(binding?.directory ?? null, concludedOf);
}

/**
 * {@link useHostDiscoveryConcluded} for a caller that holds the directory
 * itself because it renders above `HostRuntimeProvider`, where the binding's
 * context is not in reach.
 */
export function useDirectoryDiscoveryConcluded(
  directory: HostDirectoryService | null,
): boolean {
  return useDirectoryFlag(directory, concludedOf);
}

/**
 * Whether discovery concluded on a FAILURE to read this account's host list
 * (`HostDirectoryService.hasFailedDiscovery()`): the registry read failed, or
 * the fleet a listing triggered could not be read. Subscribed the same way,
 * for the same reason, and `false` before a binding exists.
 */
export function useHostDiscoveryFailed(): boolean {
  const binding = useHostBinding();
  return useDirectoryFlag(binding?.directory ?? null, failedOf);
}

/**
 * Whether this shell still waits for its first list of computers
 * (`HostDirectoryService.awaitsFirstListing()`). Until it arrives, a computer
 * that is missing or reads offline is not known to be either.
 */
export function useAwaitsFirstListing(): boolean {
  const binding = useHostBinding();
  return useDirectoryFlag(binding?.directory ?? null, awaitsFirstListingOf);
}

/**
 * Whether `hostId` missing from a caller's ROWS says nothing: the first list
 * is still awaited, or the directory lists the computer and the rows, which
 * reach a caller through a query, are a beat behind it.
 */
export function useHostListingUnsettled(
  hostId: string,
  subscribed: boolean,
): boolean {
  const binding = useHostBinding();
  const read = useCallback(
    (directory: HostDirectoryService) =>
      directory.awaitsFirstListing() || directory.findById(hostId) !== null,
    [hostId],
  );
  return useDirectoryFlag(
    subscribed ? (binding?.directory ?? null) : null,
    read,
  );
}

/**
 * Whether `rows`, which reach a caller through a query, may leave out one of
 * the account's computers: the first list is still awaited, or the directory
 * already lists a computer they do not hold yet. For a caller that acts on
 * having asked every computer.
 */
export function useHostRowsIncomplete(
  rows: readonly HostDirectoryEntry[] | undefined,
): boolean {
  const binding = useHostBinding();
  const read = useCallback(
    (directory: HostDirectoryService) => {
      if (directory.awaitsFirstListing() || rows === undefined) return true;
      const heldIds = new Set(rows.map((row) => row.hostId));
      return directory.snapshot().some((entry) => !heldIds.has(entry.hostId));
    },
    [rows],
  );
  return useDirectoryFlag(binding?.directory ?? null, read);
}

function awaitsFirstListingOf(directory: HostDirectoryService): boolean {
  return directory.awaitsFirstListing();
}

function concludedOf(directory: HostDirectoryService): boolean {
  return directory.hasConcludedDiscovery();
}

function failedOf(directory: HostDirectoryService): boolean {
  return directory.hasFailedDiscovery();
}

/**
 * One answer read off the directory, again on every emit: also when the rows
 * an emit carries are equal to the previous ones.
 */
export function useDirectoryFlag(
  directory: HostDirectoryService | null,
  read: (directory: HostDirectoryService) => boolean,
): boolean {
  const subscribe = useCallback(
    (callback: () => void) => {
      if (directory === null) {
        return () => undefined;
      }
      const subscription = subscribeToHostDirectory(directory, callback);
      return () => {
        subscription.dispose();
      };
    },
    [directory],
  );
  const getSnapshot = useCallback(
    () => (directory === null ? false : read(directory)),
    [directory, read],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
