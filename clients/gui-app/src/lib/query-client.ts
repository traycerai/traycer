import { noteProviderInvalidation } from "@/lib/query/provider-invalidation";
import { trackListObservers } from "@/lib/list-reads";
import {
  matchQuery,
  MutationCache,
  type MutationCacheNotifyEvent,
  notifyManager,
  type Query,
  QueryCache,
  QueryClient,
  type InvalidateOptions,
  type InvalidateQueryFilters,
  type QueryFilters,
  type QueryKey,
} from "@tanstack/react-query";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  appLogger,
  describeLogError,
  describeLogErrorSummary,
  type AppLogFields,
  type AppLogValue,
} from "@/lib/logger";
import { CloudEpicTasksRequestContextTimeoutError } from "@/lib/cloud-epic-tasks-query/request-context-timeout-error";
import { UnaskedFirstPageReadError } from "@/lib/cloud-epic-tasks-query/unasked-first-page-read";
import { CloudEpicTasksVerdictWithdrawnError } from "@/lib/cloud-epic-tasks-query/verdict-withdrawn-error";
import { UnsupportedHistoryFilterError } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { installConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { worktreeQuerySuccessOrderFor } from "@/lib/worktree/worktree-query-success-order";
import {
  isModelCatalogQuery,
  markModelCatalogInvalidationsTracked,
  noteModelCatalogInvalidation,
} from "@/lib/query/model-catalog-invalidation";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const SAFE_QUERY_KEY_MARKERS = new Set([
  "auth",
  "host",
  "git",
  "capabilities",
  "listChangedFiles",
  "fileDiff",
]);

class AppQueryCache extends QueryCache {
  /**
   * TanStack answers an exact key by hashing it again for every query in the
   * cache. Every query here is filed under `hashAppQueryKey`, so one lookup
   * finds the only query that can match.
   */
  override findAll(filters: QueryFilters | undefined): Query[] {
    if (filters?.exact !== true || filters.queryKey === undefined)
      return super.findAll(filters);
    const query = this.get(hashAppQueryKey(filters.queryKey));
    return query !== undefined && matchQuery(filters, query) ? [query] : [];
  }

  override find<TQueryFnData, TError, TData>(
    filters: QueryFilters & { readonly queryKey: QueryKey },
  ): Query<TQueryFnData, TError, TData> | undefined {
    if (filters.exact === false) return super.find(filters);
    const query = this.get<TQueryFnData, TError, TData>(
      hashAppQueryKey(filters.queryKey),
    );
    return query !== undefined && matchQuery({ ...filters, exact: true }, query)
      ? query
      : undefined;
  }
}

class AppMutationCache extends MutationCache {
  override notify(event: MutationCacheNotifyEvent): void {
    // Only pending mutations receive changed observer options. Idle and
    // settled observers otherwise wake every cache watcher on each commit.
    if (
      event.type === "observerOptionsUpdated" &&
      event.mutation?.state.status !== "pending"
    ) {
      return;
    }
    super.notify(event);
  }
}

class AppQueryClient extends QueryClient {
  override invalidateQueries<Key extends QueryKey = QueryKey>(
    filters: InvalidateQueryFilters<Key> | undefined,
    options: InvalidateOptions | undefined,
  ): Promise<void> {
    const key = filters?.queryKey ?? [];
    if (key.length > 0 && key[0] !== "host")
      return super.invalidateQueries(filters, options);
    noteProviderInvalidation(this, key);
    if (
      key.length > 2 &&
      !hostQueryKeys.matchesMethodOnAnyHost(key, "agent.gui.listModels")
    )
      return super.invalidateQueries(filters, options);

    // Count even repeated invalidations. The refetch pass can select a
    // different set, so only the base invalidation pass tracks generations.
    const matches = filters?.predicate;
    return notifyManager.batch(() => {
      const invalidated = super.invalidateQueries(
        {
          ...filters,
          refetchType: "none",
          predicate: (query) => {
            if (matches !== undefined && !matches(query)) return false;
            if (isModelCatalogQuery(query)) noteModelCatalogInvalidation(query);
            return true;
          },
        },
        options,
      );
      if (filters?.refetchType === "none") return invalidated;
      return this.refetchQueries(
        { ...filters, type: filters?.refetchType ?? filters?.type ?? "active" },
        options,
      );
    });
  }
}

const QUERY_ERROR_LOG_WINDOW_MS = 60_000;
const MAX_QUERY_ERROR_LOG_QUERIES = 512;
const MAX_QUERY_ERROR_CODES_PER_QUERY = 8;

interface QueryErrorLogEntry {
  lastLoggedAt: number;
  suppressedCount: number;
}

function errorLogCode(error: unknown): string {
  if (error instanceof HostRpcError) return error.code;
  if (error instanceof Error) {
    const code = "code" in error ? error.code : undefined;
    if (typeof code === "string" && /^[A-Za-z0-9_.:-]+$/.test(code)) {
      return code;
    }
    return error.name;
  }
  return typeof error;
}

/**
 * Suppresses repeated `[query] request failed` warnings for the same
 * `(queryHash, code)` within {@link QUERY_ERROR_LOG_WINDOW_MS}. The first
 * failure logs immediately in full; repeats report their `suppressedCount`
 * when the window elapses or when the query recovers. Keys stay internal and
 * are never logged because some query keys carry account identities.
 */
function createQueryErrorLogSuppressor() {
  const byQuery = new Map<string, Map<string, QueryErrorLogEntry>>();

  function touchQuery(queryHash: string): Map<string, QueryErrorLogEntry> {
    let byCode = byQuery.get(queryHash);
    if (byCode !== undefined) {
      byQuery.delete(queryHash);
      byQuery.set(queryHash, byCode);
      return byCode;
    }
    if (byQuery.size >= MAX_QUERY_ERROR_LOG_QUERIES) {
      const oldest = byQuery.keys().next().value;
      if (oldest !== undefined) byQuery.delete(oldest);
    }
    byCode = new Map<string, QueryErrorLogEntry>();
    byQuery.set(queryHash, byCode);
    return byCode;
  }

  return {
    recordError(
      queryHash: string,
      code: string,
      nowMs: number,
    ): { readonly shouldLog: boolean; readonly suppressedCount: number } {
      const byCode = touchQuery(queryHash);
      const existing = byCode.get(code);
      if (existing === undefined) {
        if (byCode.size >= MAX_QUERY_ERROR_CODES_PER_QUERY) {
          const oldestCode = byCode.keys().next().value;
          if (oldestCode !== undefined) byCode.delete(oldestCode);
        }
        byCode.set(code, { lastLoggedAt: nowMs, suppressedCount: 0 });
        return { shouldLog: true, suppressedCount: 0 };
      }
      if (nowMs - existing.lastLoggedAt < QUERY_ERROR_LOG_WINDOW_MS) {
        existing.suppressedCount += 1;
        return { shouldLog: false, suppressedCount: existing.suppressedCount };
      }
      const suppressedCount = existing.suppressedCount;
      existing.lastLoggedAt = nowMs;
      existing.suppressedCount = 0;
      return { shouldLog: true, suppressedCount };
    },

    clearQuery(queryHash: string): ReadonlyArray<{
      readonly code: string;
      readonly suppressedCount: number;
    }> {
      const byCode = byQuery.get(queryHash);
      if (byCode === undefined) return [];
      byQuery.delete(queryHash);
      const suppressed: Array<{
        readonly code: string;
        readonly suppressedCount: number;
      }> = [];
      for (const [code, entry] of byCode) {
        if (entry.suppressedCount > 0) {
          suppressed.push({ code, suppressedCount: entry.suppressedCount });
        }
      }
      return suppressed;
    },
  };
}

/**
 * Builds a `QueryClient` with the app's production configuration. Exported
 * (rather than only the singleton below) so integration tests can run against
 * the exact defaults the app runs with - the global `staleTime` in particular
 * changes `fetchQuery` semantics (it serves still-fresh cache without
 * fetching), and a test-local bare `new QueryClient()` silently exercises a
 * different behavior than production.
 */
export function createAppQueryClient(): QueryClient {
  const errorLogSuppressor = createQueryErrorLogSuppressor();
  const client = new AppQueryClient({
    queryCache: new AppQueryCache({
      onError: (error, query) => {
        const decision = errorLogSuppressor.recordError(
          query.queryHash,
          errorLogCode(error),
          Date.now(),
        );
        if (!decision.shouldLog) return;
        appLogger.warn("[query] request failed", {
          queryKey: summarizeQueryKey(query.queryKey),
          failureCount: query.state.fetchFailureCount,
          fetchStatus: query.state.fetchStatus,
          status: query.state.status,
          error: describeRequestError(error),
          ...(decision.suppressedCount > 0
            ? { suppressedCount: decision.suppressedCount }
            : {}),
        });
      },
      onSuccess: (_data, query) => {
        const suppressed = errorLogSuppressor.clearQuery(query.queryHash);
        for (const entry of suppressed) {
          appLogger.info("[query] request recovered", {
            queryKey: summarizeQueryKey(query.queryKey),
            errorCode: entry.code,
            suppressedCount: entry.suppressedCount,
          });
        }
      },
    }),
    mutationCache: new AppMutationCache({
      onError: (error, _variables, _context, mutation) => {
        appLogger.warn("[mutation] request failed", {
          mutationKey: summarizeQueryKey(mutation.options.mutationKey ?? []),
          failureCount: mutation.state.failureCount,
          status: mutation.state.status,
          error: describeRequestError(error),
        });
      },
    }),
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        staleTime: 60 * 1000,
        // A `RetryableTransportError` has already been retried to exhaustion by
        // the transport layer (`createRetryingMessenger`); retrying it again here
        // multiplies the dial-timeout cost (transport attempts × query attempts).
        // Let it surface immediately; everything else keeps the single retry.
        // The History fetcher's two admission refusals are terminal for the
        // same reason as each other: a retry would start another full
        // request-context wait, or re-ask a store that will refuse the
        // withdrawn verdict again. A list read nobody asked for has its reader's
        // next read for a retry. A lasting refusal (signed out, no access, a
        // host that cannot serve the call) answers the same at once, so it
        // surfaces on its first answer too.
        retry: (failureCount, error) =>
          lastingHostRefusal(error) === null &&
          !(error instanceof RetryableTransportError) &&
          !(error instanceof CloudEpicTasksRequestContextTimeoutError) &&
          !(error instanceof CloudEpicTasksVerdictWithdrawnError) &&
          !(error instanceof UnaskedFirstPageReadError) &&
          !(error instanceof UnsupportedHistoryFilterError) &&
          failureCount < 1,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        // Never let `onlineManager` pause work. Its inputs (`navigator.onLine`
        // + window online/offline events) are exactly the browser signals the
        // wake-reconnect layer already documents as unreliable in the desktop
        // shell: after a sleep/wake Chromium can report offline indefinitely,
        // which under the default `networkMode: "online"` silently parked
        // every query (`fetchStatus: "paused"`) and every mutation
        // (paused-pending, so `disabled={isPending}` gates froze) until the
        // app was relaunched - the whole UI went inert while the streams
        // (wired to the OS resume pulse instead) kept flowing. Host RPCs
        // target the loopback host anyway, so "the network is down" must not
        // gate them even when true; cloud-bound calls fail fast into the
        // existing toast/error paths instead of pausing.
        networkMode: "always",
      },
      mutations: {
        // Same reasoning as the query default above: a paused mutation is a
        // dead button.
        networkMode: "always",
      },
    },
  });
  trackListObservers(client);
  markModelCatalogInvalidationsTracked(client);
  worktreeQuerySuccessOrderFor(client);
  installConditionPollEpisodeCoordinator(client);
  return client;
}

export const queryClient = createAppQueryClient();

/**
 * The app-wide catch-all for failed host RPCs, so this is the ONE log line most
 * support reports carry about a failure.
 *
 * It used to record `describeLogErrorSummary` for EVERY error, which keeps the
 * name and replaces the text with `messageLength` - a number. That reduced every
 * report to `{ name: "HostRpcError", messageLength: 198, stack: null }`, which
 * identifies nothing: two unrelated failures with equal-length messages are
 * indistinguishable, and no failure can be diagnosed at all.
 *
 * The split is by error TYPE, because the two kinds have different AUTHORS:
 *
 * - `HostRpcError` is host-authored diagnostic text and the thing support
 *   reports actually need. Logged in full, with the structured `code` /
 *   `method` / `requestId` the message does not carry.
 * - Everything else reaching these callbacks is app-authored and can quote the
 *   USER. `use-epic-export-artifacts-mutation` throws
 *   `"<artifact.title>" is still loading.`, and SIX hooks feeding this cache
 *   deliberately call `appLogger.errorSummary` in their own `onError`
 *   (export-artifacts, send-queued-invites, open-saved-file, mermaid-png-
 *   download, usage-image-export, git-file-diffs-batched). A global full log
 *   fires BEFORE theirs and would defeat every one of those decisions, so this
 *   branch keeps the summary.
 *
 * On the host branch specifically: `redactLogText` (inside `describeLogError`)
 * is a CREDENTIAL scrubber - it removes no filesystem path, URL, or other
 * request-derived text, so do not cite it as though it made arbitrary text
 * safe. What justifies the full message is the destination: it lands in a LOCAL
 * log file (`console.warn` -> the desktop shell's `console-message` handler ->
 * `traycer-desktop.log`), and the support bundle that log feeds already tails
 * the HOST's own log verbatim (`diagnostics.logs.tail`), which carries absolute
 * paths by construction. Crash reports record the same console line, and each
 * shell drops a host's message there before the line is kept
 * (`clients/shared/platform/console-breadcrumb.ts`,
 * `clients/mobile/src/report-egress.ts`). A new sink for these logs (telemetry,
 * auto-upload) must drop it too.
 */
function describeRequestError(error: unknown): AppLogFields {
  return error instanceof HostRpcError
    ? describeLogError(error)
    : describeLogErrorSummary(error);
}

function summarizeQueryKey(queryKey: QueryKey): AppLogValue {
  // Cost keys carry an account identity. Keep only the query family in logs.
  const length =
    queryKey[0] === "auth" &&
    (queryKey[1] === "sandbox-costs" || queryKey[1] === "sandbox-cost")
      ? 2
      : 4;
  return queryKey.slice(0, length).map((part) => {
    if (typeof part === "string") {
      return safeQueryKeyString(part);
    }
    if (Array.isArray(part)) {
      return "array";
    }
    if (part !== null && typeof part === "object") {
      return "object";
    }
    return typeof part;
  });
}

function safeQueryKeyString(value: string): string {
  if (SAFE_QUERY_KEY_MARKERS.has(value)) {
    return value;
  }
  if (value.startsWith("runner.")) {
    return value;
  }
  if (value.includes("/") || value.includes("\\") || value.length > 80) {
    return "string";
  }
  return value.includes(".") && /^[a-zA-Z0-9_.:-]+$/.test(value)
    ? value
    : "string";
}
