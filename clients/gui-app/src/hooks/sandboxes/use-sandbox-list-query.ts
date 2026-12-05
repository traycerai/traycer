import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useSandboxControlUnavailableReason } from "@/hooks/sandboxes/use-sandbox-control-unavailable-reason";
import { recordListedDestroys } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { observeAwakeResumes } from "@/lib/sandboxes/observed-resume";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";

const listReadStarts = new WeakMap<SandboxListResponse, number>();

/** The exact query answer carries its request's send time, never its arrival time. */
export function sandboxListReadSentAt(
  data: SandboxListResponse | null | undefined,
): number | null {
  return data === null || data === undefined
    ? null
    : (listReadStarts.get(data) ?? null);
}

export function sandboxListQueryOptions(
  auth: Pick<AuthService, "listSandboxes"> | null,
  userId: string | null,
  enabled: boolean,
) {
  if (auth === null) {
    return queryOptions<SandboxListResponse | null>({
      queryKey: sandboxQueryKeys.listMissing(),
      queryFn: () => Promise.resolve(null),
      enabled: false,
    });
  }
  return queryOptions<SandboxListResponse | null>({
    queryKey: sandboxQueryKeys.list(auth, userId),
    meta: signInReadMeta(userId, null),
    queryFn: async ({ client, signal }) => {
      if (signedInUserId() !== userId)
        throw new Error("Sandbox account changed");
      const sentAt = Date.now();
      const account = { changed: false };
      const unsubscribe = useAuthStore.subscribe(() => {
        if (signedInUserId() !== userId) account.changed = true;
      });
      let result: SandboxListFetchResult;
      try {
        result = await auth.listSandboxes();
      } finally {
        unsubscribe();
      }
      if (account.changed || signedInUserId() !== userId)
        throw new Error("Sandbox account changed");
      if (signal.aborted) throw new Error("Sandbox list cancelled");
      if (result.kind === "ok") {
        listReadStarts.set(result.response, sentAt);
        observeAwakeResumes(client, result.response.sandboxes, sentAt, userId);
        recordListedDestroys(result.response.sandboxes);
        return result.response;
      }
      // Thrown, never `{ sandboxes: [] }`: an empty list would read as "every
      // sandbox is gone", and the pickers and host list treat a missing
      // answer as unknown (they fail closed), which is the truth here.
      throw new Error(sandboxFailureMessage(result));
    },
    enabled,
    // The response identity owns its provenance, including identical-list refetches.
    structuralSharing: false,
    refetchOnWindowFocus: true,
  });
}

/**
 * Whether this window may read the sandbox control plane: signed in, on a
 * build that can reach it. A build that cannot reach it reads nothing, so
 * its answers stay "not known" and no picker or banner reports a failed read.
 */
export function useSandboxReadsEnabled(): boolean {
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const unavailable = useSandboxControlUnavailableReason() !== null;
  return signedIn && !unavailable;
}

/**
 * `GET /api/sandboxes`: the signed-in user's sandboxes, which carry what the
 * host list does not - `burst`, shape, region and rate. Refreshed by the
 * directory's liveness tick (see `sandboxQueryKeys.list`).
 *
 * `data` is `undefined` until the first answer and stays at the last good
 * answer through a failed refetch; a surface that needs to know a sandbox is
 * NOT burst (every picker) must treat `undefined` as "not known", never as
 * "none are burst".
 */
export function useSandboxList(): UseQueryResult<SandboxListResponse | null> {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const enabled = useSandboxReadsEnabled();
  return useQuery(sandboxListQueryOptions(auth, userId, enabled));
}
