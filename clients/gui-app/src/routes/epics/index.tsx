import { createFileRoute, redirect } from "@tanstack/react-router";
import { isStaleHistory } from "@/lib/history-search-admission";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  cloudEpicTasksFirstPageQueryOptions,
  historyCreatedSortSupported,
  historySortForHost,
  listCloudTasksRequestForHistorySearch,
  negotiatedListTasksServesLocalFirst,
} from "@/lib/cloud-epic-tasks-query";
import {
  readHistoryPagePeerId,
  registerHistoryPrefetchPeer,
} from "@/lib/cloud-epic-tasks-query/query";
import {
  clearHistorySearchParams,
  historySearchParamsSchema,
  parseHistorySearch,
} from "@/lib/history-search";
import {
  historyScopeParamsSchema,
  historyScopeToParams,
  parseHistoryScope,
} from "@/lib/history-scope";
import { requireSignedIn } from "@/lib/router-auth";
import {
  admitsLocalPlane,
  authorizesCloudCapability,
} from "@/stores/auth/auth-store";
import { EpicsIndexRoute } from "../epics-index-route-components";

export const Route = createFileRoute("/epics/")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...historySearchParamsSchema.parse(search),
    ...historyScopeParamsSchema.parse(
      historyScopeToParams(parseHistoryScope(search)),
    ),
  }),
  loaderDeps: ({ search }) => ({
    historySearch: parseHistorySearch(search),
  }),
  beforeLoad: ({ context, location, search }) => {
    requireSignedIn(context);
    const owner = context.getAuthSnapshot().contextMetadata?.userId ?? null;
    if (isStaleHistory(location, owner))
      redirect({
        to: "/epics",
        search: clearHistorySearchParams(search),
        replace: true,
        hash: true,
        throw: true,
      });
  },
  loader: ({ context, deps, location }) => {
    const historyNowMs = Date.now();
    const client = context.getHostClient();
    const auth = context.getAuthSnapshot();
    if (isStaleHistory(location, auth.contextMetadata?.userId ?? null))
      return { historyNowMs };
    if (client === null) return { historyNowMs };
    const baseRequest = listCloudTasksRequestForHistorySearch(
      deps.historySearch,
    );
    const listPeerId = readHistoryPagePeerId(
      client,
      client.getActiveHostId(),
      baseRequest,
    );
    if (listPeerId === null) return { historyNowMs };
    // SURFACE. `beforeLoad` above already admitted this session through
    // `requireSignedIn`, which is `admitsLocalPlane` - so an `unverified` user
    // IS on this route, and skipping the prefetch here handed them exactly the
    // cold History the local-first path exists to avoid. The prefetched call is
    // the same local-first `initial` leg `useCloudEpicTasksQuery` issues (see
    // `resolveCloudTasksUserId`), so admitting it here spends nothing the
    // component would not spend a moment later.
    if (!admitsLocalPlane(auth.status)) return { historyNowMs };
    // ...but only if the host will actually serve it locally. The hook applies
    // this same gate before ITS leg, and the prefetch is that leg issued
    // earlier. A manifest that has not arrived yet answers `null` and skips -
    // the component fetches the moment it arrives.
    const listTasksVersion = getNegotiatedHostMethodVersion(
      listPeerId,
      "epic.listTasks",
    );
    if (
      !authorizesCloudCapability(auth.status) &&
      !negotiatedListTasksServesLocalFirst(listTasksVersion)
    ) {
      return { historyNowMs };
    }
    const userId = auth.contextMetadata?.userId ?? null;
    if (userId === null) return { historyNowMs };
    if (client.getRequestContextUserId() !== userId) return { historyNowMs };
    // The sort `useHistoryQuery` will request on this peer, gated on the actual
    // answering method (`organization.history` vs `epic.listTasks`), so the
    // prefetch fills the exact key the component reads.
    const sort = historySortForHost(
      deps.historySearch.sort,
      historyCreatedSortSupported(listPeerId, baseRequest),
    );
    const request = listCloudTasksRequestForHistorySearch({
      ...deps.historySearch,
      sort,
    });
    const hostId = registerHistoryPrefetchPeer(client, request);
    if (hostId === null) return { historyNowMs };
    void context.queryClient.prefetchQuery(
      cloudEpicTasksFirstPageQueryOptions(hostId, userId, request),
    );
    return { historyNowMs };
  },
  component: EpicsIndexRoute,
});
