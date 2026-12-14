import { sandboxEndOf, useSandboxEnd } from "./use-sandbox-end-query";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  queryOptions,
  useQuery,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  beginSandboxRead,
  sandboxReadBoundary,
  observeListedSandboxes,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";

const listReadStarts = new WeakMap<
  SandboxListResponse,
  { readonly sentAt: number; readonly sequence: number }
>();
export { sandboxReadBoundary as sandboxListReadBoundary } from "@/stores/sandboxes/unconfirmed-sandbox-operations";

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

/** A query can join a poll sent before the click. Let that poll settle,
 * then request a new answer before considering a repeat of the action. */
export async function readSandboxListForCheck(
  read: () => Promise<SandboxListResponse | null | undefined>,
): Promise<SandboxListResponse | undefined> {
  const boundary = sandboxReadBoundary();
  let answer = await read();
  if (answer && (sandboxListReadSequence(answer) ?? 0) <= boundary)
    answer = await read();
  return answer && (sandboxListReadSequence(answer) ?? 0) > boundary
    ? answer
    : undefined;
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
    queryFn: async (context) => {
      const sentAt = Date.now();
      const sequence = beginSandboxRead();
      const result = await auth.listSandboxes();
      if (result.kind === "ok") {
        listReadStarts.set(result.response, { sentAt, sequence });
        if (!context.signal.aborted) {
          observeListedSandboxes(
            context.client,
            userId,
            result.response.sandboxes,
            sequence,
          );
        }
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
export function useSandboxList(): UseQueryResult<SandboxListResponse | null> {
  return useQuery(useSignedInSandboxList());
}

/** Follow an already observed row without starting another read on mount. */
export function useSandboxSnapshot(): UseQueryResult<SandboxListResponse | null> {
  return useQuery({ ...useSignedInSandboxList(), enabled: false });
}

/** An omitted row may be inaccessible. Ask for its end before claiming a deletion. */
export function useSandboxRecheck(sandboxId: string) {
  const list = useSandboxSnapshot();
  const end = useSandboxEnd(sandboxId, false);
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  /** Reads the sandbox again; the fresh row, or `null` when none was read. */
  const checkAgain = async (): Promise<SandboxSummary | null> => {
    const data = await readSandboxListForCheck(async () => {
      if (signedInUserId() !== userId) return null;
      const read = await list.refetch({ cancelRefetch: false });
      return read.isSuccess ? read.data : null;
    });
    if (!data || signedInUserId() !== userId) return null;
    const row = data.sandboxes.find((item) => item.id === sandboxId);
    if (row === undefined) await end.refetch();
    return row ?? null;
  };
  return { ended: sandboxEndOf(end.data) !== null, checkAgain };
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
