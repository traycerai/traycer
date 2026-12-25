import { useMemo } from "react";
import type {
  InfiniteData,
  UseInfiniteQueryResult,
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
import { useHostInfiniteQuery } from "@/hooks/host/use-host-infinite-query";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";

const METHOD = "host.usage.sandboxSummary";
/** How many of a task's sandboxes a list reads at a time by default. */
export const TASK_SANDBOX_PAGE_ROWS = 10;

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
 * The sandboxes a task was charged for in the period, in the order asked for,
 * one page at a time. `data` is one report over the pages read so far. A
 * reload reads them again from the first, so no sandbox falls between two
 * pages read at different times.
 */
export function useTaskSandboxUsage(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly windowDays: number;
  readonly sortBy: "charge" | "awake";
  readonly pageRows: number;
  readonly enabled: boolean;
  readonly membershipKey: string | null;
}): UseInfiniteQueryResult<HostSandboxUsageSummaryResponse, HostRpcError> {
  const { epicId, windowDays, sortBy, pageRows, membershipKey } = input;
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const params = useMemo(
    (): SandboxUsageRequest => ({
      epicId,
      owner: null,
      timezone: getViewerTimeZone(),
      windowDays,
      page: { limit: pageRows, cursor: null, sortBy },
      sandboxId: null,
    }),
    [epicId, windowDays, sortBy, pageRows],
  );
  return useHostInfiniteQuery<
    HostRpcRegistry,
    typeof METHOD,
    HostSandboxUsageSummaryResponse
  >({
    cacheKeyIdentity: [viewerId, membershipKey],
    client: input.client,
    method: METHOD,
    params,
    pageRequest: (cursor) => ({
      ...params,
      page: { limit: pageRows, cursor, sortBy },
    }),
    nextCursor: (page) => page.nextCursor,
    checkPage: refuseUnavailableLaterPage,
    select: joinedPages,
    preflight: refuseWithoutVerdict,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    enabled: input.enabled && authorized,
    freshness: membershipFreshness(membershipKey),
  });
}

/**
 * A previously seen task-host set can recur after membership changes.
 * Re-prove its report before showing the cached answer again.
 */
function membershipFreshness(membershipKey: string | null) {
  return membershipKey === null ? {} : { staleTime: 0 };
}

/** It has no rows and no cursor, so it would end the list early. */
function refuseUnavailableLaterPage(
  page: HostSandboxUsageSummaryResponse,
  cursor: string | null,
): void {
  if (cursor === null || page.coverage !== "unavailable") return;
  throw new HostRpcError({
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
