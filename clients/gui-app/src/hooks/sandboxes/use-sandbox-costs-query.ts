import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { UserSandboxCost } from "@traycer/protocol/host/sandbox-control";
import {
  SupersededAuthEraError,
  type AuthService,
} from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { SANDBOX_COST_REFRESH_MS } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { useSandboxControlUnavailableReason } from "@/hooks/sandboxes/use-sandbox-control-unavailable-reason";

/**
 * What the user's sandboxes accrue now, all rows together: compute while
 * awake, and storage while suspended or stopped. The awake burn alone is not
 * it - a sleeping sandbox burns nothing yet still bills its disk, so its
 * storage figure, pending charges and the balance would go stale.
 */
function accruingMillicreditsPerHour(costs: UserSandboxCost): number {
  return costs.sandboxes.reduce(
    (sum, row) => sum + row.currentRateMillicreditsPerHour,
    0,
  );
}

/**
 * The poll for the balance and the cost view: every minute while any sandbox
 * accrues credits or any row is frozen, none otherwise. With the app focused
 * on one screen and nothing changing state, no event would ever refresh the
 * two: the runway warning could cross both thresholds unseen, and a frozen
 * row, whose rate reads 0, would keep its kept-files amount from growing and,
 * after a top-up, from going with the thaw. The row's own `frozen` decides,
 * not its amount, which a server may not send. Paused while the app is in the
 * background (`refetchIntervalInBackground: false` at each use); focus
 * refetches on return.
 *
 * `failed`: the cost read is in error while the control plane is available.
 * It then polls every minute too, so one failed read is retried instead of
 * leaving "Couldn't load the cost" up, and the balance unpolled, until a
 * focus event.
 */
export function sandboxCostsRefetchInterval(
  costs: UserSandboxCost | null,
  failed: boolean,
): number | false {
  if (failed) return SANDBOX_COST_REFRESH_MS;
  if (costs === null) return false;
  return accruingMillicreditsPerHour(costs) > 0 ||
    costs.sandboxes.some((row) => row.frozen)
    ? SANDBOX_COST_REFRESH_MS
    : false;
}

class SandboxCostsReadError extends Error {
  constructor(readonly retryAtMs: number | undefined) {
    super("Sandbox cost list read failed");
  }
}

function isCurrentCostAccount(userId: string | null): boolean {
  const session = useAuthStore.getState();
  return (
    session.status === "signed-in" &&
    (session.contextMetadata?.userId ?? null) === userId
  );
}

async function readSandboxCosts(
  auth: AuthService,
  userId: string | null,
): Promise<UserSandboxCost> {
  if (!isCurrentCostAccount(userId)) throw new SupersededAuthEraError();
  const result = await auth.getSandboxCosts().catch(() => {
    throw new SandboxCostsReadError(undefined);
  });
  if (!isCurrentCostAccount(userId)) throw new SupersededAuthEraError();
  if (result.kind === "ok") return result.costs;
  // An error must never read as zero burn and hide a runway warning.
  throw new SandboxCostsReadError(result.retryAtMs);
}

export function sandboxCostsQueryOptions(
  auth: AuthService | null,
  userId: string | null,
  enabled: boolean,
) {
  if (auth === null) {
    return queryOptions<UserSandboxCost | null>({
      queryKey: sandboxQueryKeys.costsMissing(),
      queryFn: () => Promise.resolve(null),
      enabled: false,
    });
  }
  return queryOptions<UserSandboxCost | null>({
    queryKey: sandboxQueryKeys.costs(auth, userId),
    meta: signInReadMeta(userId, null),
    queryFn: () => readSandboxCosts(auth, userId),
    enabled,
    retry: false,
    retryOnMount: false,
    // On focus, on the events `useRefreshSandboxCosts` invalidates on, and
    // every minute while its own answer says a sandbox accrues or is frozen
    // (the balance it is divided into polls on the same rule there).
    refetchOnWindowFocus: true,
    // A disabled query (no control plane) never polls, so an error here is
    // always one with the control plane available.
    refetchInterval: (query) => {
      if (query.state.fetchStatus !== "idle") return false;
      const error = query.state.error;
      // The shared HTTP boundary owns this instant, even across windows.
      if (
        error instanceof SandboxCostsReadError &&
        error.retryAtMs !== undefined
      ) {
        return Math.max(1, error.retryAtMs - Date.now());
      }
      return sandboxCostsRefetchInterval(
        query.state.data ?? null,
        query.state.status === "error",
      );
    },
    refetchIntervalInBackground: false,
  });
}

/**
 * `GET /api/sandboxes/cost`: every listed sandbox's cost from the control
 * plane's ledger, and the user's awake burn (`awakeBurnMillicreditsPerHour`),
 * which the balance warnings divide the live balance by.
 *
 * Mount `useRefreshSandboxCosts` beside it on a surface that shows it, so the
 * figures move when a sandbox changes state or a Traycer turn spends credits.
 */
export function useSandboxCosts(): UseQueryResult<UserSandboxCost | null> {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const unavailable = useSandboxControlUnavailableReason() !== null;
  return useQuery(
    sandboxCostsQueryOptions(auth, userId, signedIn && !unavailable),
  );
}

/**
 * The cost list's last answer, or `null` before one, read without asking for
 * one: for a watcher mounted whatever the row set, which must not read the
 * cost of a user with no sandboxes.
 */
export function useCachedSandboxCosts(): UserSandboxCost | null {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  return useQuery(sandboxCostsQueryOptions(auth, userId, false)).data ?? null;
}
