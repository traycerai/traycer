import {
  queryOptions,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import type { SandboxEnd } from "@/lib/sandboxes/sandbox-status-row";
import { useAuthStore } from "@/stores/auth/auth-store";

// How long an answer that is not "destroyed" stands before a mount may ask
// again: the app's own freshness for a read.
const NOT_ENDED_STALE_MS = 60 * 1000;

/**
 * `GET /api/sandboxes/:id` for each sandbox the list no longer holds: what
 * ended it when the server says it was destroyed, which the list cannot say
 * since a destroyed row leaves it. One result per entry, in order, and none
 * while signed out; only an `enabled` entry is asked for. `data` is `null` for
 * any other answer (a row that is not the viewer's to read, or one that is not
 * destroyed) and `undefined` until an answer, and through a failed read.
 */
export function useSandboxEnds(
  asks: ReadonlyArray<{
    readonly sandboxId: string;
    readonly enabled: boolean;
  }>,
): ReadonlyArray<UseQueryResult<SandboxEnd | null>> {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const readsEnabled = useAuthStore((s) => s.status === "signed-in");
  return useQueries({
    queries:
      auth === null
        ? []
        : asks.map(({ sandboxId, enabled }) =>
            queryOptions<SandboxEnd | null>({
              queryKey: sandboxQueryKeys.end(auth, userId, sandboxId),
              meta: signInReadMeta(userId, null),
              queryFn: async () => {
                const result = await auth.getSandbox(sandboxId);
                if (result.kind === "ok") {
                  const { state, operation, idleMinutes } = result.sandbox;
                  if (state !== "destroyed") return null;
                  return {
                    // A row with no operation says no cause, as a cause with no
                    // words does.
                    cause: operation?.cause ?? "unknown",
                    actor: operation?.actor ?? null,
                    idleMinutes,
                  };
                }
                // An answer, not a failure: the row is not this viewer's to read,
                // which the server says the way it says "no such sandbox".
                if (result.kind === "refused" && result.status === 404)
                  return null;
                throw new Error(sandboxFailureMessage(result));
              },
              enabled: enabled && readsEnabled,
              // Destroyed is final: read once and kept for the app's life.
              staleTime: (query) =>
                query.state.data === null || query.state.data === undefined
                  ? NOT_ENDED_STALE_MS
                  : Infinity,
              gcTime: Infinity,
            }),
          ),
  });
}
