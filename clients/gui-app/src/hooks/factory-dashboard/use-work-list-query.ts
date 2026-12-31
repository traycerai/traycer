import { useMemo } from "react";
import type {
  InfiniteData,
  UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  type FactoryWorkItemKind,
  type FactoryWorkItemState,
  type FactoryWorkLabel,
  type HostWorkItemsListResponseV20,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useWorkItemsCounted } from "@/hooks/factory-dashboard/use-work-items-list-query";
import { useHostInfiniteQuery } from "@/hooks/host/use-host-infinite-query";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

const METHOD = "host.work.items.list";

/** In the key of the list's pages, beside the reads of one page. */
export const WORK_LIST_PAGES = "pages";

type WorkListRequest = RequestOfMethod<HostRpcRegistry, typeof METHOD>;

export type WorkListQuery = UseInfiniteQueryResult<
  HostWorkItemsListResponseV20,
  HostRpcError
>;

/** What the full list is narrowed to. An older computer takes none of it. */
export interface WorkListFilter {
  readonly state: FactoryWorkItemState | null;
  readonly producerAgentId: string | null;
  readonly search: string | null;
}

/**
 * Every work item of the period, one page at a time, newest first.
 * A computer from before `host.work.items.list@2` answers by last update and
 * refuses a filter, so it is asked for the plain list whatever `filter` says.
 */
export function useWorkListQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly windowDays: number;
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
  readonly filter: WorkListFilter;
  readonly enabled: boolean;
}): WorkListQuery {
  const viewerId = useCloudChatViewerId();
  const counted = useWorkItemsCounted(input.hostId);
  const { epicId, windowDays, kinds, labels } = input;
  // As the tiles count; an older computer knows only the last change.
  const basis = counted ? "delivered" : "updated";
  const { state, producerAgentId, search } = input.filter;
  const params = useMemo(
    (): WorkListRequest => ({
      epicId,
      timezone: getViewerTimeZone(),
      windowDays,
      kinds: kinds === null ? null : [...kinds],
      labels: labels === null ? null : [...labels],
      limit: FACTORY_ITEMS_WIDGET_LIMIT_MAX,
      cursor: null,
      basis,
      state: counted ? state : null,
      producerAgentId: counted ? producerAgentId : null,
      search: counted ? search : null,
    }),
    [
      basis,
      counted,
      epicId,
      kinds,
      labels,
      producerAgentId,
      search,
      state,
      windowDays,
    ],
  );
  return useHostInfiniteQuery<
    HostRpcRegistry,
    typeof METHOD,
    HostWorkItemsListResponseV20
  >({
    cacheKeyIdentity: [viewerId, WORK_LIST_PAGES],
    client: input.client,
    method: METHOD,
    params,
    pageRequest: (cursor) => ({ ...params, cursor }),
    nextCursor: (page) => page.nextCursor,
    acceptPage: (page) => page,
    select: joinedPages,
    preflight: () => undefined,
    responseTimeoutMs: null,
    enabled: input.enabled,
    freshness: {},
  }).query;
}

/**
 * The pages as one answer, with the newest counts. An item delivered or
 * changed between two reads can be on both pages; it keeps its first place
 * and its newest state.
 */
function joinedPages(
  data: InfiniteData<HostWorkItemsListResponseV20, string | null>,
): HostWorkItemsListResponseV20 {
  const newest = data.pages[data.pages.length - 1];
  const items = new Map(
    data.pages.flatMap((page) =>
      page.items.map((item) => [item.itemId, item] as const),
    ),
  );
  return { ...newest, items: [...items.values()] };
}
