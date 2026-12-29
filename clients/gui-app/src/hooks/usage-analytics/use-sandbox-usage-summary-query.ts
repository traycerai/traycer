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
import { useViewerLocalDay } from "@/hooks/usage-analytics/use-viewer-local-day";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import type { SandboxUsagePaging } from "@/components/usage-analytics/sandbox-usage-summary";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";

const METHOD = "host.usage.sandboxSummary";
/** How many sandboxes a list reads at a time by default. */
export const SANDBOX_USAGE_PAGE_ROWS = 10;
export const LATER_PAGE_UNAVAILABLE_MESSAGE =
  "The next page of sandbox usage is unavailable.";

type SandboxUsageRequest = RequestOfMethod<HostRpcRegistry, typeof METHOD>;

const refuseWithoutVerdict = cloudVerdictPreflight(METHOD);

/** The charges of one sandbox of a task. Lists are read by {@link useSandboxUsagePages}. */
export function useSandboxUsageSummary(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly sandboxId: string;
  readonly windowDays: number;
  readonly enabled: boolean;
  readonly membershipKey: string | null;
}) {
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const localDay = useViewerLocalDay();
  const params = useMemo(
    () => ({
      epicId: input.epicId,
      owner: null,
      timezone: localDay.timezone,
      windowDays: input.windowDays,
      page: null,
      sandboxId: input.sandboxId,
    }),
    [input.epicId, input.windowDays, input.sandboxId, localDay.timezone],
  );
  const query = useHostQuery<HostRpcRegistry, typeof METHOD>({
    cacheKeyIdentity: [viewerId, input.membershipKey, localDay.date],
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
    todayDate: localDay.date,
    data: query.isEnabled ? query.data : undefined,
  };
}

/**
 * One sandbox's daily charges under an account owner (`host.usage.sandboxSummary@2.0`),
 * without a page. Callers must gate `enabled` on negotiated `@2.0+` support.
 */
export function useAccountSandboxUsageSummary(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly owner: UsageOwnerScope;
  readonly sandboxId: string;
  readonly windowDays: number;
  readonly enabled: boolean;
}) {
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const localDay = useViewerLocalDay();
  const params = useMemo(
    (): SandboxUsageRequest => ({
      epicId: null,
      owner: input.owner,
      timezone: localDay.timezone,
      windowDays: input.windowDays,
      page: null,
      sandboxId: input.sandboxId,
    }),
    [input.owner, input.windowDays, input.sandboxId, localDay.timezone],
  );
  const query = useHostQuery<HostRpcRegistry, typeof METHOD>({
    cacheKeyIdentity: [viewerId, localDay.date],
    client: input.client,
    method: METHOD,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    params,
    preflight: refuseWithoutVerdict,
    options: {
      enabled: input.enabled && authorized,
      poll: false,
    },
  });
  return {
    query,
    timezone: params.timezone,
    todayDate: localDay.date,
    data: query.isEnabled ? query.data : undefined,
  };
}

/** Whose sandboxes a list holds: a task's, or an account's by its owner. */
type SandboxListScope =
  | { readonly epicId: string; readonly owner: null }
  | { readonly epicId: null; readonly owner: UsageOwnerScope };

export interface SandboxUsagePages {
  /** `data` is one report over the pages read so far. */
  readonly query: UseInfiniteQueryResult<
    HostSandboxUsageSummaryResponse,
    HostRpcError
  >;
  readonly timezone: string;
  readonly todayDate: string;
  /** The list could not be read. A later page that failed leaves the rows before it. */
  readonly unread: boolean;
  readonly paging: SandboxUsagePaging;
}

/**
 * The sandboxes a task or an account was charged for in the period, in the
 * order asked for, one page at a time. A reload reads the pages again from
 * the first, so no sandbox falls between two pages read at different times.
 */
export function useSandboxUsagePages(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly scope: SandboxListScope;
  readonly windowDays: number;
  readonly sortBy: "charge" | "awake";
  readonly pageRows: number;
  readonly enabled: boolean;
  readonly membershipKey: string | null;
}): SandboxUsagePages {
  const { windowDays, sortBy, pageRows, membershipKey } = input;
  const { epicId, owner } = input.scope;
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const localDay = useViewerLocalDay();
  const params = useMemo(
    (): SandboxUsageRequest => ({
      epicId,
      owner,
      timezone: localDay.timezone,
      windowDays,
      page: { limit: pageRows, cursor: null, sortBy },
      sandboxId: null,
    }),
    [epicId, owner, windowDays, sortBy, pageRows, localDay.timezone],
  );
  const { query } = useHostInfiniteQuery<
    HostRpcRegistry,
    typeof METHOD,
    HostSandboxUsageSummaryResponse
  >({
    cacheKeyIdentity: [viewerId, membershipKey, localDay.date],
    client: input.client,
    method: METHOD,
    params,
    pageRequest: (cursor) => ({
      ...params,
      page: { limit: pageRows, cursor, sortBy },
    }),
    nextCursor: (page) => page.nextCursor,
    acceptPage: (page, cursor) => {
      refuseUnavailableLaterPage(page, cursor);
      return page;
    },
    select: joinedPages,
    preflight: refuseWithoutVerdict,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    enabled: input.enabled && authorized,
    freshness: membershipFreshness(membershipKey),
  });
  const { isEnabled, isFetchNextPageError } = query;
  return {
    query,
    timezone: params.timezone,
    todayDate: localDay.date,
    unread: query.isError && !isFetchNextPageError,
    paging: {
      hasMore: isEnabled && query.hasNextPage,
      loadingMore: query.isFetchingNextPage,
      failed: isFetchNextPageError,
      onMore: () => {
        if (query.isFetching) return;
        void query.fetchNextPage({ cancelRefetch: false });
      },
    },
  };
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
    message: LATER_PAGE_UNAVAILABLE_MESSAGE,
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
