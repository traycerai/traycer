import { useEffect } from "react";
import {
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { useHostBinding } from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  registerHostPickerDirectory,
  useHostPickerListQuery,
} from "@/hooks/host/use-host-picker-list";
import { subscribeToHostDirectory } from "@/lib/host/host-directory-subscription";
import { uiQueryKeys } from "@/lib/query-keys";

interface SharedDirectoryRefetch {
  consumers: number;
  readonly subscription: Disposable;
}

const sharedRefetches = new WeakMap<
  QueryClient,
  Map<string, SharedDirectoryRefetch>
>();

/**
 * Refetches the list on every directory emit while any consumer is mounted.
 * One listener serves them all: they read one key, so a listener each would
 * make every emit cost the square of their number.
 */
function retainDirectoryRefetch(
  queryClient: QueryClient,
  directory: HostDirectoryService,
  directoryId: string,
): () => void {
  const refetches =
    sharedRefetches.get(queryClient) ??
    new Map<string, SharedDirectoryRefetch>();
  sharedRefetches.set(queryClient, refetches);
  const refetch = refetches.get(directoryId) ?? {
    consumers: 0,
    subscription: subscribeToHostDirectory(directory, () => {
      void queryClient.invalidateQueries({
        queryKey: uiQueryKeys.hostPicker(directoryId),
      });
    }),
  };
  refetches.set(directoryId, refetch);
  refetch.consumers += 1;
  return () => {
    refetch.consumers -= 1;
    if (refetch.consumers > 0) return;
    refetches.delete(directoryId);
    refetch.subscription.dispose();
  };
}

/**
 * Subscribe to the picker list and track directory changes.
 */
export function useHostDirectoryList(): UseQueryResult<
  readonly HostDirectoryEntry[]
> {
  return useHostDirectoryListQuery(true);
}

/**
 * `useHostDirectoryList` with the observer's subscription under the caller's
 * control.
 *
 * `subscribed: false` reads the cached list and joins nothing: no observer on
 * the query, no mount-time refetch (the query is deliberately stale on mount,
 * see `useHostPickerList`), and no `onChange` -> invalidate listener of its
 * own. It is for a consumer whose LIVE reading arrives from a provider higher
 * up (`useHostDirectoryReading`): a sidebar row mounting in a long list must
 * not add its own observer, refetch and invalidate listener per row when the
 * panel above it already holds all three.
 */
export function useHostDirectoryListQuery(
  subscribed: boolean,
): UseQueryResult<readonly HostDirectoryEntry[]> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const directory = binding === null ? null : binding.directory;
  const directoryId =
    directory === null ? null : registerHostPickerDirectory(directory);

  useEffect(() => {
    if (!subscribed || directory === null || directoryId === null) return;
    // A host may publish after an empty boot read. Invalidate the same key
    // on change so mounted readers retain data during refetch. Keep staleTime
    // at zero in useHostPickerList for readers mounting later.
    return retainDirectoryRefetch(queryClient, directory, directoryId);
  }, [subscribed, directory, directoryId, queryClient]);

  return useHostPickerListQuery(directoryId, subscribed);
}
