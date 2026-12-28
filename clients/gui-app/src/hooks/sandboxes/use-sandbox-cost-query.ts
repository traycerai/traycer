import { useEffect, useRef, useState } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  refreshSandboxCostQueries,
  SANDBOX_COST_REFRESH_MS,
} from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import {
  claimSandboxCostDayRefresh,
  recordSandboxCostDay,
  sandboxCostDayKey,
  useSandboxCostDay,
  viewerLocalDayKey,
} from "@/hooks/sandboxes/sandbox-cost-day-store";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useViewerLocalDay } from "@/hooks/usage-analytics/use-viewer-local-day";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { useAuthStore } from "@/stores/auth/auth-store";

const MIDNIGHT_REFRESH_MAX_RETRIES = 3;

function singleCostDayScope(userId: string | null, sandboxId: string): string {
  return `cost:${userId ?? ""}:${sandboxId}`;
}

export function sandboxCostQueryOptions(
  auth: AuthService,
  userId: string | null,
  sandboxId: string,
) {
  return queryOptions<SandboxCost | null>({
    queryKey: sandboxQueryKeys.cost(auth, userId, sandboxId),
    meta: signInReadMeta(userId, null),
    queryFn: async () => {
      const timezone = getViewerTimeZone();
      const requestDayKey = sandboxCostDayKey(timezone, Date.now());
      const result = await auth.getSandboxCost(sandboxId, timezone);
      if (result.kind === "ok") {
        recordSandboxCostDay(
          auth,
          singleCostDayScope(userId, sandboxId),
          requestDayKey,
        );
        return result.cost;
      }
      throw new Error(sandboxFailureMessage(result));
    },
    staleTime: 0,
    retry: false,
  });
}

/** One sandbox's ledger, for a view of that sandbox alone; the list reads `useSandboxCosts`. */
export function useSandboxCost(
  summary: SandboxSummary,
  accruing: boolean,
): UseQueryResult<SandboxCost | null> {
  const auth = useHostBinding()?.auth ?? null;
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const enabled = auth !== null && signedIn;
  const client = useQueryClient();
  const { id, state, frozen, lastTransitionAt } = summary;
  const localDayKey = viewerLocalDayKey(useViewerLocalDay());
  const scope = singleCostDayScope(userId, id);
  const answeredDay = useSandboxCostDay(auth, scope);
  const previous = useRef<{
    readonly auth: AuthService;
    readonly userId: string | null;
    readonly sandboxId: string;
    readonly state: string;
    readonly frozen: boolean;
    readonly lastTransitionAt: number;
  } | null>(null);
  useEffect(() => {
    if (!enabled) {
      previous.current = null;
      return;
    }
    const prior = previous.current;
    previous.current = {
      auth,
      userId,
      sandboxId: id,
      state,
      frozen,
      lastTransitionAt,
    };
    if (
      prior?.auth === auth &&
      prior.userId === userId &&
      prior.sandboxId === id &&
      (prior.state !== state ||
        prior.frozen !== frozen ||
        prior.lastTransitionAt !== lastTransitionAt)
    ) {
      refreshSandboxCostQueries(
        client,
        sandboxQueryKeys.cost(auth, userId, id),
      );
    }
  }, [auth, userId, id, state, frozen, lastTransitionAt, client, enabled]);
  const [seenDay, setSeenDay] = useState(localDayKey);
  const [rolledOverTo, setRolledOverTo] = useState<string | null>(null);
  if (seenDay !== localDayKey) {
    setSeenDay(localDayKey);
    setRolledOverTo(localDayKey);
  }
  const stale =
    answeredDay !== undefined
      ? answeredDay !== localDayKey
      : rolledOverTo === localDayKey;
  const result = useQuery<SandboxCost | null>(
    auth === null
      ? {
          queryKey: sandboxQueryKeys.costMissing(),
          enabled: false,
          queryFn: () => null,
        }
      : {
          ...sandboxCostQueryOptions(auth, userId, id),
          enabled,
          refetchOnMount: "always",
          refetchInterval: accruing ? SANDBOX_COST_REFRESH_MS : false,
          refetchIntervalInBackground: false,
          retry: (failureCount) =>
            stale && failureCount < MIDNIGHT_REFRESH_MAX_RETRIES,
          retryDelay: SANDBOX_COST_REFRESH_MS,
          select: (value) => (stale ? null : value),
        },
  );
  // Declared after `useQuery` so TanStack updates the observer's `retry`
  // option with `stale = true` before the rollover invalidation fetches.
  useEffect(() => {
    if (!enabled || !stale) return;
    if (!claimSandboxCostDayRefresh(client, auth, scope, localDayKey)) return;
    refreshSandboxCostQueries(client, sandboxQueryKeys.cost(auth, userId, id));
  }, [auth, enabled, stale, scope, userId, id, localDayKey, client]);
  return result;
}
