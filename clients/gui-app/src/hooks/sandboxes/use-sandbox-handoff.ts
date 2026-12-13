import { useEffect } from "react";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  SandboxHandoffFetchResult,
  SandboxHandoffRequest,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import {
  sandboxHandoffSettled,
  sandboxHandoffStage,
} from "@/lib/sandboxes/sandbox-handoff-copy";
import { useAuthStore } from "@/stores/auth/auth-store";

/** How often an open dialog reads a move that is still under way. */
const SANDBOX_HANDOFF_STATUS_POLL_MS = 2_000;

type HandoffAuth = Pick<AuthService, "runSandboxHandoff">;

function handoffStatusKey(
  auth: HandoffAuth | null,
  userId: string | null,
  operationKey: string | null,
): readonly unknown[] {
  return ["auth", "sandbox-handoff", auth, userId, operationKey];
}

/** True once the answer says the move is finished or rolled back. */
function settledAnswer(answer: SandboxHandoffFetchResult | undefined): boolean {
  return (
    answer !== undefined &&
    (answer.kind !== "ok" ||
      sandboxHandoffSettled(sandboxHandoffStage(answer.status.phase)))
  );
}

function handoffStatusQueryOptions(
  auth: HandoffAuth | null,
  userId: string | null,
  operationKey: string | null,
  signedIn: boolean,
) {
  return queryOptions<SandboxHandoffFetchResult>({
    queryKey: handoffStatusKey(auth, userId, operationKey),
    queryFn: () =>
      auth === null || operationKey === null
        ? Promise.resolve<SandboxHandoffFetchResult>({ kind: "unauthorized" })
        : auth.runSandboxHandoff({ verb: "status", operationKey }),
    enabled: signedIn && auth !== null && operationKey !== null,
    refetchInterval: (query) =>
      settledAnswer(query.state.data) ? false : SANDBOX_HANDOFF_STATUS_POLL_MS,
    staleTime: 0,
  });
}

/**
 * The caller's own view of one move, read while the dialog that shows it is
 * open (`operationKey` null reads nothing). It is read again every few
 * seconds only until the move finishes or rolls back; a settled move is not
 * read again, and closing the dialog stops the reads. Once it settles, the
 * sandbox lists are read again so the row shows where the sandbox went.
 */
export function useSandboxHandoffStatus(
  operationKey: string | null,
): UseQueryResult<SandboxHandoffFetchResult> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const status = useQuery(
    handoffStatusQueryOptions(
      binding === null ? null : binding.auth,
      userId,
      operationKey,
      signedIn,
    ),
  );
  const settledOk = status.data?.kind === "ok" && settledAnswer(status.data);
  useEffect(() => {
    if (!settledOk) return;
    void queryClient.invalidateQueries({
      queryKey: sandboxQueryKeys.listAll(),
    });
    void queryClient.invalidateQueries({
      queryKey: authQueryKeys.registeredHostsAll(),
    });
  }, [settledOk, queryClient]);
  return status;
}

/**
 * One step of a move: plan, accept, execute or cancel. The answer is the
 * caller's own view of the operation, which becomes the status the dialog
 * shows.
 */
export function useSandboxHandoffStep(): UseMutationResult<
  SandboxHandoffFetchResult,
  Error,
  SandboxHandoffRequest
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const auth = binding === null ? null : binding.auth;
  return useMutation<SandboxHandoffFetchResult, Error, SandboxHandoffRequest>({
    mutationFn: (request) =>
      auth === null
        ? Promise.resolve<SandboxHandoffFetchResult>({ kind: "unauthorized" })
        : auth.runSandboxHandoff(request),
    onSuccess: (answer) => {
      if (answer.kind !== "ok") return;
      queryClient.setQueryData(
        handoffStatusKey(auth, userId, answer.status.operationKey),
        answer,
      );
    },
  });
}
