import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { EPIC_INDEX_MAX_SEARCH_QUERY_LENGTH } from "@traycer/protocol/host/epic/index-questions";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useEpicIndexQuestion } from "@/hooks/epic/use-epic-index-question";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

export interface UseEpicIndexSearchTitlesArgs {
  /** The task's index session; `null` asks nothing (the task reads its own artifacts). */
  readonly session: ArtifactIndexSession | null;
  /** The task session's own host client: the computer that serves its index lane. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  /** Matched as typed; an empty query lists every title. */
  readonly query: string;
  /** Strictly ascending; empty for every kind. */
  readonly kinds: readonly EpicArtifactKind[];
  readonly limit: number;
  readonly enabled: boolean;
  /** Shows the previous hits while the next query is answered (`useEpicIndexQuestion`). */
  readonly keepPreviousAnswer: boolean;
}

/**
 * The first page of `epic.index.searchTitles`: the task's artifacts whose
 * title contains `query`, in the serving computer's order (titles that start
 * with the query first, then by activity). The serving computer matches and
 * orders by the contract's rule, the same on a host and on Traycer cloud, so
 * the caller shows the hits as they come and never filters or sorts them
 * again.
 */
export function useEpicIndexSearchTitles(
  args: UseEpicIndexSearchTitlesArgs,
): HostQueryResult<
  ResponseOfMethod<HostRpcRegistry, "epic.index.searchTitles">
> {
  const { epicId, query, kinds, limit } = args;
  const params = useMemo(
    () => ({
      epicId,
      query: query.slice(0, EPIC_INDEX_MAX_SEARCH_QUERY_LENGTH),
      kinds: [...kinds],
      limit,
      cursor: null,
    }),
    [epicId, query, kinds, limit],
  );
  return useEpicIndexQuestion({
    session: args.session,
    client: args.client,
    method: "epic.index.searchTitles",
    params,
    enabled: args.enabled,
    keepPreviousAnswer: args.keepPreviousAnswer,
  });
}
