import { invalidateListAfterMutation } from "@/lib/list-reads";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { RevokeAllSessionsResponse } from "@traycer/protocol/auth/devices-sessions";
import type { RevokeAllSessionsFetchResult } from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import type { AuthService } from "@/lib/auth/auth-service";
import { StepUpRequiredError } from "@/lib/auth/step-up-flow";
import { useHostBinding } from "@/lib/host";
import { authMutationKeys, authQueryKeys } from "@/lib/query-keys";
import { stopSignedInSandboxes } from "@/lib/sandboxes/stop-session-sandboxes";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface RevokedAllSessions extends RevokeAllSessionsResponse {
  /** The names of those whose stop is not known to have worked; null when none could be listed. */
  readonly sandboxesStillRunning: readonly string[] | null;
}

interface RevokeAllSessionsMutationContext {
  readonly auth: AuthService | null;
  readonly userId: string | null;
}

function unwrapRevokeAllSessionsResult(
  result: RevokeAllSessionsFetchResult,
): RevokeAllSessionsResponse {
  if (result.kind === "ok") {
    return result.response;
  }
  if (result.kind === "step-up-required") {
    throw new StepUpRequiredError();
  }
  if (result.kind === "unauthorized") {
    throw new Error("Sign in again to try that.");
  }
  throw new Error("Couldn't reach Traycer to sign out everywhere.");
}

/** Stops the account's sandboxes, then signs every session out. */
export function useAuthRevokeAllSessions(): UseMutationResult<
  RevokedAllSessions,
  Error,
  () => boolean,
  RevokeAllSessionsMutationContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: authMutationKeys.revokeAllSessions(),
    onMutate: (): RevokeAllSessionsMutationContext => ({
      auth: binding === null ? null : binding.auth,
      userId: useAuthStore.getState().contextMetadata?.userId ?? null,
    }),
    mutationFn: async (isCurrent): Promise<RevokedAllSessions> => {
      if (binding === null || !isCurrent()) {
        throw new Error("Sign in to manage sessions.");
      }
      const { auth } = binding;
      const chosen = auth.chosenSignIn();
      const sandboxesStillRunning = await stopSignedInSandboxes(auth);
      if (!auth.signInCurrent(chosen)) {
        throw new Error("Sign in to manage sessions.");
      }
      const result = await auth.revokeAllSessions();
      return {
        ...unwrapRevokeAllSessionsResult(result),
        sandboxesStillRunning,
      };
    },
    onSuccess: (_data, _variables, context) => {
      if (context.auth === null || context.userId === null) {
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.userSessions(context.auth, context.userId),
      });
      // Sign-out-everywhere also revokes host sessions server-side, so the
      // Remote Host registry list must refetch to reflect it.
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHosts(context.auth, context.userId),
      });
    },
  });
}
