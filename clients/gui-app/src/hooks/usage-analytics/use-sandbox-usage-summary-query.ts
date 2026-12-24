import { useMemo } from "react";
import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  HostSandboxUsageSummaryResponse,
  UsageOwnerScope,
} from "@traycer/protocol/host/usage-analytics/schemas";
import {
  hostClientUnavailableError,
  useHostQuery,
} from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { queryKeys } from "@/lib/query-keys";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";

const METHOD = "host.usage.sandboxSummary";
const TASK_SANDBOX_PAGE_ROWS = 10;

type SandboxUsageRequest = RequestOfMethod<HostRpcRegistry, typeof METHOD>;

const refuseWithoutVerdict = cloudVerdictPreflight(METHOD);

/**
 * The sandbox charges of an account (`epicId` null), or of one sandbox of a
 * task. A task's list is read by {@link useTaskSandboxUsage}.
 */
export function useSandboxUsageSummary(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string | null;
  readonly sandboxId: string | null;
  readonly owner: UsageOwnerScope | null;
  readonly windowDays: number;
  readonly enabled: boolean;
  readonly membershipKey: string | null;
}) {
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const params = useMemo(
    () => ({
      epicId: input.epicId,
      owner: input.owner,
      timezone: getViewerTimeZone(),
      windowDays: input.windowDays,
      page: null,
      sandboxId: input.sandboxId,
    }),
    [input.epicId, input.owner, input.windowDays, input.sandboxId],
  );
  const query = useHostQuery<HostRpcRegistry, typeof METHOD>({
    cacheKeyIdentity: [viewerId, input.membershipKey],
    client: input.client,
    method: METHOD,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    params,
    preflight: refuseWithoutVerdict,
    options: {
      enabled: input.enabled && authorized,
      poll: false,
      ...membershipFreshness(input.membershipKey),
    },
  });
  return {
    ...query,
    timezone: params.timezone,
    data: query.isEnabled ? query.data : undefined,
  };
}

/**
 * The sandboxes a task was charged for in the period, largest charge first,
 * one page at a time. `data` is one report over the pages read so far. A
 * reload reads them again from the first, so no sandbox falls between two
 * pages read at different times.
 */
export function useTaskSandboxUsage(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly windowDays: number;
  readonly enabled: boolean;
  readonly membershipKey: string | null;
}): UseInfiniteQueryResult<HostSandboxUsageSummaryResponse, HostRpcError> {
  const { client, epicId, windowDays, membershipKey } = input;
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const readiness = useReactiveHostReadiness(client);
  const params = useMemo(
    (): SandboxUsageRequest => ({
      epicId,
      owner: null,
      timezone: getViewerTimeZone(),
      windowDays,
      page: { limit: TASK_SANDBOX_PAGE_ROWS, cursor: null },
      sandboxId: null,
    }),
    [epicId, windowDays],
  );
  const readPage = ({
    pageParam,
    signal,
  }: {
    readonly pageParam: string | null;
    readonly signal: AbortSignal;
  }): Promise<HostSandboxUsageSummaryResponse> =>
    withHostQueryErrorBoundary(METHOD, async () => {
      if (client === null) throw hostClientUnavailableError(METHOD);
      refuseWithoutVerdict();
      const page = await client.requestWithOptions(
        METHOD,
        {
          ...params,
          page: { limit: TASK_SANDBOX_PAGE_ROWS, cursor: pageParam },
        },
        {
          responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
          idempotencyKey: null,
          requiredHostMethodVersion: null,
          signal,
        },
      );
      // It has no rows and no cursor, so it would end the list early.
      if (pageParam !== null && page.coverage === "unavailable")
        throw laterPageUnavailable();
      return page;
    });
  return useInfiniteQuery(
    infiniteQueryOptions<
      HostSandboxUsageSummaryResponse,
      HostRpcError,
      HostSandboxUsageSummaryResponse,
      readonly unknown[],
      string | null
    >({
      queryKey: [
        ...queryKeys.hostMethod<HostRpcRegistry, typeof METHOD>(
          readiness.hostId,
          METHOD,
          params,
        ),
        viewerId,
        membershipKey,
      ],
      queryFn: readPage,
      initialPageParam: null,
      getNextPageParam: (page) => page.nextCursor,
      select: joinedPages,
      meta: stampHostRpcMethod(undefined, METHOD),
      enabled:
        input.enabled && authorized && client !== null && readiness.canExecute,
      ...membershipFreshness(membershipKey),
    }),
  );
}

/**
 * A previously seen task-host set can recur after membership changes.
 * Re-prove its report before showing the cached answer again.
 */
function membershipFreshness(membershipKey: string | null) {
  return membershipKey === null ? {} : { staleTime: 0 };
}

function laterPageUnavailable(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "The next page of sandbox usage is unavailable.",
    requestId: "sandbox-usage-page",
    method: METHOD,
    fatalDetails: null,
  });
}

/**
 * The newest page's period and totals over every page's rows. A sandbox whose
 * charge moved between two reads can be on both pages; its newest row stands.
 */
function joinedPages(
  data: InfiniteData<HostSandboxUsageSummaryResponse, string | null>,
): HostSandboxUsageSummaryResponse {
  const newest = data.pages[data.pages.length - 1];
  const rows = data.pages.flatMap((page) => page.sandboxes);
  const newestIndex = new Map(rows.map((row, index) => [row.sandboxId, index]));
  return {
    ...newest,
    sandboxes: rows.filter(
      (row, index) => newestIndex.get(row.sandboxId) === index,
    ),
  };
}
