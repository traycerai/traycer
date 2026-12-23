import { useEffect, useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostSandboxResourcesRequest } from "@traycer/protocol/host/usage-analytics/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import { calendarWindowStart } from "@/lib/usage-analytics/day-window";

const REFRESH_MS = 300_000;

class AttemptClock {
  private last: number | null = null;
  record(): void {
    this.last = Date.now();
  }
  read(): number | null {
    return this.last;
  }
}

// Keep the query hash as an input to clock allocation. Otherwise the React
// compiler can reuse the same clock across two cache misses.
function attemptClockFor(client: QueryClient, queryHash: string): AttemptClock {
  const prior = client.getQueryCache().get(queryHash)
    ?.meta?.sandboxResourceAttempt;
  return prior instanceof AttemptClock ? prior : new AttemptClock();
}

type Window =
  | { readonly kind: "hours"; readonly hours: number }
  | { readonly kind: "calendar"; readonly days: number };

function foreground(): boolean {
  return isDocumentVisible() && document.hasFocus();
}

function windowAt(
  window: Window,
  now: number,
  timezone: string,
): { fromAtMs: number; toAtMs: number } {
  if (window.kind === "hours")
    return { fromAtMs: now - window.hours * 3_600_000, toAtMs: now };
  return {
    fromAtMs: calendarWindowStart(window.days, timezone, now),
    toAtMs: now + 1,
  };
}

export function useSandboxResourcesQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly scope: HostSandboxResourcesRequest["scope"];
  readonly window: Window;
  readonly timezone: string;
  readonly enabled: boolean;
}) {
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const readiness = useReactiveHostReadiness(input.client);
  // The stable key names a rolling range; its concrete edges are set at dispatch.
  const duration =
    input.window.kind === "hours" ? input.window.hours : input.window.days * 24;
  const params: HostSandboxResourcesRequest = {
    scope: input.scope,
    fromAtMs: 0,
    toAtMs: duration * 3_600_000,
    timezone: input.timezone,
  };
  const cacheKeyIdentity = [viewerId, input.window.kind];
  const client = useQueryClient();
  const queryHash = useHostQueryEntryHash<
    HostRpcRegistry,
    "host.usage.sandboxResources"
  >({
    client: input.client,
    method: "host.usage.sandboxResources",
    params,
    cacheKeyIdentity,
  });
  const clock = useMemo(
    () => attemptClockFor(client, queryHash),
    [client, queryHash],
  );
  const query = useHostQuery<HostRpcRegistry, "host.usage.sandboxResources">({
    client: input.client,
    method: "host.usage.sandboxResources",
    params,
    cacheKeyIdentity,
    buildRequest: (request) => ({
      ...request,
      ...windowAt(input.window, Date.now(), request.timezone),
    }),
    preflight: () => {
      cloudVerdictPreflight("host.usage.sandboxResources")();
      clock.record();
    },
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    options: {
      enabled: false,
      poll: false,
      meta: { sandboxResourceAttempt: clock },
      gcTime: REFRESH_MS,
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      retryOnMount: false,
      retry: false,
    },
  });
  const { isFetching, refetch, dataUpdatedAt, errorUpdatedAt, computerNeeded } =
    query;
  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      const cachedAt = Math.max(dataUpdatedAt, errorUpdatedAt);
      const lastAt = Math.max(clock.read() ?? 0, cachedAt);
      const last = lastAt > 0 ? lastAt : null;
      if (
        !input.enabled ||
        !authorized ||
        (!readiness.canExecute && !computerNeeded) ||
        isFetching ||
        !foreground()
      )
        return;
      const delay =
        last === null ? 0 : Math.max(0, last + REFRESH_MS - Date.now());
      timer = window.setTimeout(() => {
        if (!foreground()) return;
        const latest = clock.read() ?? last;
        if (latest !== null && Date.now() - latest < REFRESH_MS) {
          schedule();
          return;
        }
        void refetch({ cancelRefetch: false });
      }, delay);
    };
    const unsubscribe = subscribeDocumentVisibility(schedule);
    window.addEventListener("focus", schedule);
    window.addEventListener("blur", schedule);
    schedule();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      unsubscribe();
      window.removeEventListener("focus", schedule);
      window.removeEventListener("blur", schedule);
    };
  }, [
    authorized,
    input.enabled,
    clock,
    readiness.canExecute,
    computerNeeded,
    isFetching,
    refetch,
    dataUpdatedAt,
    errorUpdatedAt,
  ]);
  return query;
}
