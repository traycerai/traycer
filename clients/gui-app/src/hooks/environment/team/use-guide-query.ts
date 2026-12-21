import { useEffect } from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentConfigurationGuideGetResponseV11,
  EnvironmentConfigurationGuideResetResponse,
  EnvironmentConfigurationGuideSetResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { useCanEditConfigurationNow } from "@/components/settings/environment/configuration-source";
import {
  configurationReadMatches,
  invalidateConfigurationReads,
} from "@/hooks/environment/environment-host-list-key";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { READ_BOUND_MS } from "./use-bounded-read";
import type { TeamViewingHost } from "./use-team-viewing-host";

const GET = "environment.configuration.guide.get";
const SET = "environment.configuration.guide.set";
const RESET = "environment.configuration.guide.reset";
export const GUIDE_WRITE_TIMEOUT_MS = 30_000;

export interface GuideTarget {
  readonly client: NonNullable<TeamViewingHost["client"]>;
  readonly environmentId: string;
  readonly viewerId: string;
}

export function useConfigurationGuideQuery(target: GuideTarget) {
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const cache = useQueryClient().getQueryCache();
  const query = useHostQuery({
    cacheKeyIdentity: [target.viewerId],
    client: target.client,
    method: GET,
    params: { environmentId: target.environmentId },
    preflight: cloudVerdictPreflight(GET),
    options: { poll: true, enabled: target.viewerId.length > 0 && authorized },
  });
  const { entryHash, isFetching } = query;
  useEffect(() => {
    const entry = cache.get(entryHash);
    if (!isFetching || entry === undefined) return;
    // Retry must not rejoin a hung initial request. Never cancel a newer read.
    const pending = entry.promise;
    const timer = setTimeout(() => {
      if (entry.promise === pending && entry.state.fetchStatus === "fetching")
        void entry.cancel({ revert: true });
    }, READ_BOUND_MS);
    return () => clearTimeout(timer);
  }, [cache, entryHash, isFetching]);
  return query;
}

type SaveRequest = {
  readonly text: string;
  readonly revision: string;
  readonly signal: AbortSignal;
};

export function useConfigurationGuideMutations({
  client,
  environmentId,
}: GuideTarget) {
  const mayEdit = useCanEditConfigurationNow();
  const guard = (signal: AbortSignal, method: typeof SET | typeof RESET) =>
    guardHostDispatch(
      signal,
      () =>
        mayEdit() &&
        authorizesCloudCapability(useAuthStore.getState().status) &&
        readHostMethodSupport(client.getActiveHostId(), method) === true,
    );
  const set = useHostMutation({
    client,
    method: SET,
    options: {
      mutationKey: environmentMutationKeys.configurationGuideSet(),
      retry: false,
      networkMode: "always",
    },
    mapVariables: ({ text, revision }: SaveRequest) => ({
      environmentId,
      text,
      revision,
    }),
    signalFor: ({ signal }) => signal,
    dispatchSignalFor: ({ signal }) => guard(signal, SET),
  });
  const reset = useHostMutation({
    client,
    method: RESET,
    options: {
      mutationKey: environmentMutationKeys.configurationGuideReset(),
      retry: false,
      networkMode: "always",
    },
    mapVariables: (_signal: AbortSignal) => ({ environmentId }),
    signalFor: (signal) => signal,
    dispatchSignalFor: (signal) => guard(signal, RESET),
  });
  return { set, reset };
}

export type GuideWrite = (
  signal: AbortSignal,
) => Promise<
  | EnvironmentConfigurationGuideSetResponse
  | EnvironmentConfigurationGuideResetResponse
>;

// Bound the entire leg, including a queued write. Abort both the wait and any
// dispatch that has not yet left the host client's queue.
async function withGuideDeadline<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const expiry = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    controller.abort();
    expiry.reject(controller.signal.reason);
  }, ms);
  try {
    return await Promise.race([run(controller.signal), expiry.promise]);
  } finally {
    clearTimeout(timer);
  }
}

export function useGuideWriteAndRead() {
  const queries = useQueryClient();
  const press = useWritePress();
  return async (
    entryHash: string,
    environmentId: string,
    write: GuideWrite,
  ) => {
    const origin = press();
    const cache = queries.getQueryCache();
    // Capture the rendered key and its pinned useHostQuery requester before
    // the editor can disappear and its inactive cache entry can be collected.
    const entry =
      cache.get<EnvironmentConfigurationGuideGetResponseV11>(entryHash);
    const request = entry?.options.queryFn;
    const answer = await withGuideDeadline(GUIDE_WRITE_TIMEOUT_MS, write).catch(
      () => null,
    );
    invalidateConfigurationReads(queries, environmentId, []);
    void queries.invalidateQueries({
      predicate: (query) =>
        configurationReadMatches(query.queryKey, environmentId, [GET]),
      refetchType: "none",
    });
    await cache.get(entryHash)?.cancel({ revert: true });
    const before = cache.get(entryHash)?.state.dataUpdateCount ?? 0;
    const failedRead = (error: unknown) => {
      const stale = cache.get(entryHash);
      // A second page can already be reading this key. Do not cancel its
      // request or discard an answer that has since advanced the entry.
      if (stale !== undefined && stale.state.dataUpdateCount <= before)
        stale.setState({
          data: undefined,
          error: toHostRpcError(error, GET),
          status: "error",
          fetchStatus: "idle",
        });
      return { answer, guide: undefined };
    };
    if (
      entry === undefined ||
      typeof request !== "function" ||
      writePressEnded(origin)
    )
      return failedRead(new Error("Guide read unavailable"));
    try {
      const guide = await withGuideDeadline(READ_BOUND_MS, (signal) =>
        queries.fetchQuery(
          queryOptions({
            queryKey: entry.queryKey,
            meta: entry.meta,
            staleTime: 0,
            retry: false,
            networkMode: "always",
            // The page owns this signal through a computer switch.
            queryFn: ({ client, queryKey, meta }) =>
              request({ client, queryKey, meta, signal }),
          }),
        ),
      );
      if (
        (cache.get(entryHash)?.state.dataUpdateCount ?? 0) <= before ||
        writePressEnded(origin)
      )
        return failedRead(new Error("Guide read did not refresh"));
      return { answer, guide };
    } catch (error) {
      return failedRead(error);
    }
  };
}
