import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  notifyManager,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  PlacementQueryBaseline,
  PlacementReadFence,
} from "@/hooks/environment/use-one-plan-move";

export const ZERO_PLACEMENT_BASELINE: PlacementQueryBaseline = {
  dataCount: 0,
  errorCount: 0,
};

type FencedCatalogState = "answered" | "failed" | "refetch" | "pending";

function classifyFencedCatalogState(input: {
  readonly fenced: boolean;
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly isPaused: boolean;
  readonly dataCount: number;
  readonly errorCount: number;
  readonly baselineDataCount: number;
  readonly baselineErrorCount: number;
}): FencedCatalogState {
  if (!input.fenced) {
    if (input.isSuccess) return "answered";
    return input.isError ? "failed" : "pending";
  }
  if (input.isFetching) return "pending";
  if (input.isSuccess && input.dataCount > input.baselineDataCount) {
    return "answered";
  }
  if (
    input.isPaused ||
    (input.isError && input.errorCount > input.baselineErrorCount)
  ) {
    return "failed";
  }
  if (
    input.dataCount <= input.baselineDataCount &&
    input.errorCount <= input.baselineErrorCount
  ) {
    return "refetch";
  }
  return "pending";
}

/** Decide from the query's own answer counts, even when its data is unchanged. */
export function useFencedCatalog(
  enabled: boolean,
  placementFence: PlacementReadFence | null,
  envListHash: string,
  envList: Pick<
    UseQueryResult<unknown, unknown>,
    "isSuccess" | "isError" | "isFetching" | "isPaused" | "refetch"
  >,
): FencedCatalogState {
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback(
    (onChange: () => void) =>
      cache.subscribe(notifyManager.batchCalls(onChange)),
    [cache],
  );
  // An immediate refetch can publish identical data without a render in
  // between. Read its counts and status from one immutable Query state.
  const catalog = useSyncExternalStore(subscribe, () =>
    enabled && placementFence !== null
      ? cache.get(envListHash)?.state
      : undefined,
  );

  const listBaseline =
    placementFence === null
      ? ZERO_PLACEMENT_BASELINE
      : (placementFence.get(envListHash) ?? ZERO_PLACEMENT_BASELINE);
  const catalogState = classifyFencedCatalogState({
    fenced: placementFence !== null,
    isSuccess: catalog ? catalog.status === "success" : envList.isSuccess,
    isError: catalog ? catalog.status === "error" : envList.isError,
    isFetching: catalog
      ? catalog.fetchStatus === "fetching"
      : envList.isFetching,
    isPaused: catalog ? catalog.fetchStatus === "paused" : envList.isPaused,
    dataCount: catalog?.dataUpdateCount ?? 0,
    errorCount: catalog?.errorUpdateCount ?? 0,
    baselineDataCount: listBaseline.dataCount,
    baselineErrorCount: listBaseline.errorCount,
  });

  useEffect(() => {
    if (!enabled || catalogState !== "refetch") return;
    void envList.refetch();
  }, [catalogState, enabled, envList]);

  return catalogState;
}
