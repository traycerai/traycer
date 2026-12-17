import * as setup from "./use-sandbox-setup-held";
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
import { recordListedDestroys } from "@/stores/sandboxes/ended-sandbox-hosts-store";

const listReadStarts = new WeakMap<
  SandboxListResponse,
  { readonly sentAt: number; readonly sequence: number }
>();
export { sandboxListReadBoundary } from "./use-sandbox-setup-held";

/** The exact query answer carries its request's send time, never its arrival time. */
export function sandboxListReadSentAt(
  data: SandboxListResponse | null | undefined,
): number | null {
  return data === null || data === undefined
    ? null
    : (listReadStarts.get(data)?.sentAt ?? null);
}

export function sandboxListReadSequence(
  data: SandboxListResponse,
): number | null {
  return listReadStarts.get(data)?.sequence ?? null;
}

// Each account's latest read: another account's read never supersedes it.
const latestReadByUser = new Map<string | null, number>();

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
    // The signal is read only after the answer, so an unmount lets the read finish.
    queryFn: async (context) => {
      const sentAt = Date.now();
      const sequence = setup.nextListRead();
      latestReadByUser.set(userId, sequence);
      const result = await auth.listSandboxes();
      if (context.signal.aborted || sequence !== latestReadByUser.get(userId))
        return null;
      if (result.kind === "ok") {
        listReadStarts.set(result.response, { sentAt, sequence });
        const owner = useAuthStore.getState().contextMetadata?.userId ?? null;
        if (userId === owner)
          setup.recordSetupRead(result.response.sandboxes, sequence);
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

/** Whether this window may read the signed-in person's sandboxes. */
export function useSandboxReadsEnabled(): boolean {
  return useAuthStore((state) => state.status === "signed-in");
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
export function useSandboxList(
  active: boolean | void,
): UseQueryResult<SandboxListResponse | null> {
  return useQuery(useSignedInSandboxList(active !== false));
}

/** The list query of the window's signed-in person. */
function useSignedInSandboxList(active: boolean) {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const enabled = useSandboxReadsEnabled();
  return sandboxListQueryOptions(auth, userId, enabled && active);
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
    ...useSignedInSandboxList(true),
    select,
    refetchInterval,
    refetchIntervalInBackground: false,
  });
}
