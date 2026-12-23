import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ResolveArtifactByPathRequest,
  ResolveArtifactByPathResponse,
  ResolveArtifactByPathResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { hostQueryKeys } from "@/lib/query-keys";

export interface FetchResolveArtifactByPathArgs {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  /**
   * Active/default host id - epics are listed from it and the resolved
   * artifact tab is stamped with it (matching sidebar artifact opens), NOT the
   * chat's `tabHostId`. Also scopes the cache key so a host swap can't serve
   * a stale id.
   */
  readonly hostId: string;
  readonly epicId: string;
  /** Absolute artifact `index.md` path lifted from the markdown href. */
  readonly filePath: string;
}

/**
 * Imperative read of `epic.resolveArtifactByPath` for a link click - gui-app
 * mandates host RPC through TanStack Query, but a click is imperative, so this
 * routes through `queryClient.fetchQuery` rather than a render-bound
 * `useHostQuery`. The host-scoped key (`{ epicId, filePath }`) dedupes clicks
 * made while the first one's answer is on its way.
 *
 * Only a successful `{ artifact: null }` reports a miss. Keep rejections
 * distinct so callers cannot mistake a denied or failed read for absence.
 */
export async function fetchResolveArtifactByPath(
  args: FetchResolveArtifactByPathArgs,
): Promise<ResolveArtifactByPathResult | null> {
  const params: ResolveArtifactByPathRequest = {
    epicId: args.epicId,
    filePath: args.filePath,
  };
  // Named request fn (not an inline closure in `queryFn`) so the host-scoped
  // key stays the cache identity - the client is addressed by `hostId`, never
  // a key dep (mirrors `hostQueryOptions`).
  const request = (): Promise<ResolveArtifactByPathResponse> =>
    args.client.request("epic.resolveArtifactByPath", params);
  const queryKey = hostQueryKeys.resolveArtifactByPath(args.hostId, params);
  const response = await args.queryClient.fetchQuery({
    queryKey,
    queryFn: request,
    // Every click asks: a path can gain an artifact or lose one at any time,
    // and nothing here is told.
    staleTime: 0,
  });
  return response.artifact;
}
