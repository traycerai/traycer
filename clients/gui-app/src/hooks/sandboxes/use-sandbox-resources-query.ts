import { useEffect, useRef } from "react";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostSandboxResourcesRequest } from "@traycer/protocol/host/usage-analytics/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostQuery } from "@/hooks/host/use-host-query";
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

const REFRESH_MS = 300_000;
type Window =
  | { readonly kind: "hours"; readonly hours: number }
  | { readonly kind: "calendar"; readonly days: number };

function foreground(): boolean {
  return isDocumentVisible() && document.hasFocus();
}

function windowAt(
  window: Window,
  now: number,
): { fromAtMs: number; toAtMs: number } {
  if (window.kind === "hours")
    return { fromAtMs: now - window.hours * 3_600_000, toAtMs: now };
  const start = new Date(now);
  start.setDate(start.getDate() - window.days + 1);
  start.setHours(0, 0, 0, 0);
  return { fromAtMs: start.getTime(), toAtMs: now + 1 };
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
  const identity = JSON.stringify([
    readiness.hostId,
    input.scope,
    input.window,
    input.timezone,
    viewerId,
  ]);
  const attempts = useRef(new Map<string, number>());
  // The stable key names a rolling range; its concrete edges are set at dispatch.
  const duration =
    input.window.kind === "hours" ? input.window.hours : input.window.days * 24;
  const params: HostSandboxResourcesRequest = {
    scope: input.scope,
    fromAtMs: 0,
    toAtMs: duration * 3_600_000,
    timezone: input.timezone,
  };
  const query = useHostQuery<HostRpcRegistry, "host.usage.sandboxResources">({
    client: input.client,
    method: "host.usage.sandboxResources",
    params,
    cacheKeyIdentity: [viewerId, input.window.kind],
    buildRequest: (request) => ({
      ...request,
      ...windowAt(input.window, Date.now()),
    }),
    preflight: () => {
      cloudVerdictPreflight("host.usage.sandboxResources")();
      attempts.current.set(identity, Date.now());
    },
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    options: {
      enabled: false,
      poll: false,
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
      const lastAt = Math.max(attempts.current.get(identity) ?? 0, cachedAt);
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
        const latest = attempts.current.get(identity) ?? last;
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
    identity,
    readiness.canExecute,
    computerNeeded,
    isFetching,
    refetch,
    dataUpdatedAt,
    errorUpdatedAt,
  ]);
  return query;
}
