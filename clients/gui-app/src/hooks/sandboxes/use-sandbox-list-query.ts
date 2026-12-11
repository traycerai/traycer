import {
  queryOptions,
  useQuery,
  type UseQueryOptions,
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

const listReadStarts = new WeakMap<
  SandboxListResponse,
  { readonly sentAt: number; readonly sequence: number }
>();
let listReadSequence = 0;

/** The exact query answer carries its request's send time, never its arrival time. */
export function sandboxListReadSentAt(
  data: SandboxListResponse | null | undefined,
): number | null {
  return data === null || data === undefined
    ? null
    : (listReadStarts.get(data)?.sentAt ?? null);
}

/** Orders list dispatches within this window, independently of the clock. */
export function sandboxListReadBoundary(): number {
  return listReadSequence;
}

export function sandboxListReadSequence(
  data: SandboxListResponse,
): number | null {
  return listReadStarts.get(data)?.sequence ?? null;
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
    queryFn: async () => {
      const sentAt = Date.now();
      const sequence = ++listReadSequence;
      const result = await auth.listSandboxes();
      if (result.kind === "ok") {
        listReadStarts.set(result.response, { sentAt, sequence });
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
  return useQuery(useSignedInSandboxList());
}

/** The list query of the window's signed-in person. */
function useSignedInSandboxList() {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const enabled = useSandboxReadsEnabled();
  return sandboxListQueryOptions(auth, userId, enabled);
}

/**
 * {@link useSandboxList} read through `select`. A caller that reads only
 * `data` re-renders when the selected value changes. The list itself is a
 * new object on every tick, so `select` needs to reuse equal results.
 */
export function useSandboxListSelection<T>(
  select: (list: SandboxListResponse | null) => T,
  refetchInterval: UseQueryOptions<
    SandboxListResponse | null,
    Error,
    T
  >["refetchInterval"],
): UseQueryResult<T> {
  return useQuery({
    ...useSignedInSandboxList(),
    select,
    refetchInterval,
    refetchIntervalInBackground: false,
  });
}
