import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  beginSandboxRead,
  observeSandboxOperations,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import type { SandboxEnd } from "@/lib/sandboxes/sandbox-status-row";
import { useAuthStore } from "@/stores/auth/auth-store";

// How long an answer that is not "destroyed" stands before a mount may ask
// again: the app's own freshness for a read.
const NOT_ENDED_STALE_MS = 60 * 1000;

/** What ended a row the server says is destroyed with no outcome still unproved. */
export function sandboxEndOf(
  row: SandboxSummary | null | undefined,
): SandboxEnd | null {
  if (row?.state !== "destroyed" || row.operation?.evidence) return null;
  return {
    cause: row.operation?.cause ?? "unknown",
    actor: row.operation?.actor ?? null,
    idleMinutes: row.idleMinutes,
  };
}

/**
 * `GET /api/sandboxes/:id` for a sandbox the list no longer holds: what ended
 * it when the server says it was destroyed, which the list cannot say since a
 * destroyed row leaves it. Details also needs a live answer when the list
 * omitted a row but a direct read proved the operation did not start.
 * `data` is the row, `null` for one that is not the viewer's to read, and
 * `undefined` until an answer and through a failed read; {@link sandboxEndOf}
 * says what ended it.
 */
export function useSandboxEnd(
  sandboxId: string,
  enabled: boolean,
): UseQueryResult<SandboxSummary | null> {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const readsEnabled = useAuthStore((s) => s.status === "signed-in");
  return useQuery<SandboxSummary | null>(
    auth === null
      ? {
          queryKey: sandboxQueryKeys.endMissing(),
          enabled: false,
          queryFn: () => null,
        }
      : {
          queryKey: sandboxQueryKeys.end(auth, userId, sandboxId),
          meta: signInReadMeta(userId, null),
          queryFn: async (context) => {
            const sequence = beginSandboxRead();
            const result = await auth.getSandbox(sandboxId);
            if (result.kind === "ok") {
              if (!context.signal.aborted) {
                observeSandboxOperations(
                  context.client,
                  userId,
                  [result.sandbox],
                  sequence,
                );
              }
              return result.sandbox;
            }
            // An answer, not a failure: the row is not this viewer's to read,
            // which the server says the way it says "no such sandbox".
            if (result.kind === "refused" && result.status === 404) return null;
            throw new Error(sandboxFailureMessage(result));
          },
          enabled: enabled && readsEnabled,
          // Destroyed is final: read once and kept for the app's life.
          staleTime: ({ state }) =>
            sandboxEndOf(state.data) ? Infinity : NOT_ENDED_STALE_MS,
          gcTime: Infinity,
        },
  );
}
