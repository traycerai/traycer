import { queryOptions, useQuery } from "@tanstack/react-query";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordListedEnd,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";

// Delivery's single-row query also drives setup and can fall back to the list.
// Only a direct, matching answer can explain a revoked session.
export function useRevokedSandboxQuery(hostId: string | null) {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((s) =>
    s.status === "signed-in" ? (s.contextMetadata?.userId ?? null) : null,
  );
  const sandboxId = useListedSandboxStatesStore((s) =>
    hostId === null ? null : (s.sandboxIds.get(hostId) ?? null),
  );
  return useQuery(
    queryOptions({
      queryKey: sandboxQueryKeys.revokedHost(auth, userId, hostId, sandboxId),
      meta: signInReadMeta(userId, null),
      enabled: auth !== null && userId !== null && sandboxId !== null,
      queryFn: async ({ client, queryKey, signal }) => {
        if (!auth || !userId || !sandboxId || !hostId) return null;
        const chosen = auth.chosenSignIn();
        if (chosen.userId !== userId) return null;
        const result = await auth.getSandbox(sandboxId);
        if (
          signal.aborted ||
          !auth.signInCurrent(chosen) ||
          useListedSandboxStatesStore.getState().sandboxIds.get(hostId) !==
            sandboxId
        )
          return null;
        if (
          result.kind === "network-error" ||
          (result.kind === "refused" && result.status >= 500)
        )
          throw new Error(sandboxFailureMessage(result));
        if (
          result.kind !== "ok" ||
          result.sandbox.hostId !== hostId ||
          result.sandbox.id !== sandboxId
        ) {
          // An inconclusive read cannot undo a confirmed teardown in progress.
          return client.getQueryData(queryKey) === "destroying"
            ? "destroying"
            : null;
        }
        const row = result.sandbox;
        recordListedEnd(row);
        return row.state;
      },
      gcTime: 0,
      staleTime: 0,
      // A press can replace even the first in-flight read. TanStack joins a
      // fetch with undefined data instead of cancelling it on refetch.
      initialData: null,
      networkMode: "always",
      // Let each read settle for Retry. Schedule background checks separately
      // so a failed poll keeps the cadence of the last known destroying row.
      retry: false,
      refetchInterval: ({ state }) => {
        if (state.data === "destroying") return 5_000;
        if (state.status === "error")
          return state.errorUpdateCount < 3 ? 10_000 : false;
        // A read immediately after the close may still see the live row.
        return state.data === "awake" && state.dataUpdateCount < 3
          ? 10_000
          : false;
      },
    }),
  );
}
