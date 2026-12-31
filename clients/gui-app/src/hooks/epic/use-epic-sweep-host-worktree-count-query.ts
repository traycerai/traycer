import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useWorktreeHostListingForClient } from "@/hooks/worktree/use-worktree-host-listing";
import { countTaskWorktrees } from "@/components/epics/sweep-host-model";

/**
 * Read the shared non-spawning listing on demand for a reachable popover
 * row. Return null while loading or unavailable so only a known empty
 * result can display zero.
 */
export function useEpicSweepHostWorktreeCount(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly enabled: boolean;
}): number | null {
  // The shared host listing: warm whenever any other worktree surface has read
  // this host, and refreshed by the host's `worktree.changed` frames.
  const listing = useWorktreeHostListingForClient(
    input.client,
    input.enabled && input.client !== null,
  );
  if (!input.enabled || !listing.isSuccess || listing.isFetching) return null;
  return countTaskWorktrees(listing.worktrees, input.selectedEpicIds);
}
