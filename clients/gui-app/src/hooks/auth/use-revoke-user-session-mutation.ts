import { invalidateListAfterMutation } from "@/lib/list-reads";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  ListUserSessionsResponse,
  RevokeUserSessionResponse,
} from "@traycer/protocol/auth/devices-sessions";
import type { RevokeUserSessionFetchResult } from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import type { AuthService } from "@/lib/auth/auth-service";
import { StepUpRequiredError } from "@/lib/auth/step-up-flow";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { authMutationKeys, authQueryKeys } from "@/lib/query-keys";
import { stopSandboxOfHost } from "@/lib/sandboxes/stop-session-sandboxes";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface RevokeUserSessionInput {
  readonly familyId: string;
  readonly useStepUpCredential: boolean;
  readonly isCurrent: () => boolean;
}

interface RevokeUserSessionMutationContext {
  readonly auth: AuthService | null;
  readonly directory: HostDirectoryService | null;
  readonly userId: string | null;
}

export interface RevokedUserSession extends RevokeUserSessionResponse {
  readonly stoppedSandbox: boolean;
}

function unwrapRevokeUserSessionResult(
  result: Exclude<RevokeUserSessionFetchResult, { kind: "sandbox" }>,
): RevokeUserSessionResponse {
  if (result.kind === "ok") {
    return result.response;
  }
  if (result.kind === "step-up-required") {
    throw new StepUpRequiredError();
  }
  if (result.kind === "not-found") {
    throw new Error("This session is no longer available.");
  }
  if (result.kind === "unauthorized") {
    throw new Error("Sign in again to try that.");
  }
  throw new Error("Couldn't reach Traycer to sign out this session.");
}

export function useAuthRevokeUserSession(
  familyId: string,
): UseMutationResult<
  RevokedUserSession,
  Error,
  RevokeUserSessionInput,
  RevokeUserSessionMutationContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: authMutationKeys.revokeUserSession(familyId),
    onMutate: (): RevokeUserSessionMutationContext => ({
      auth: binding === null ? null : binding.auth,
      directory: binding === null ? null : binding.directory,
      userId: useAuthStore.getState().contextMetadata?.userId ?? null,
    }),
    mutationFn: async (
      input: RevokeUserSessionInput,
    ): Promise<RevokedUserSession> => {
      if (binding === null || !input.isCurrent()) {
        throw new Error("Sign in to manage sessions.");
      }
      const result = await binding.auth.revokeUserSession(
        input.familyId,
        input.useStepUpCredential,
      );
      if (result.kind === "sandbox") {
        await stopSandboxOfHost(binding.auth, result.hostId);
        return {
          familyId: input.familyId,
          revoked: true,
          stoppedSandbox: true,
        };
      }
      return {
        ...unwrapRevokeUserSessionResult(result),
        stoppedSandbox: false,
      };
    },
    onSuccess: async ({ stoppedSandbox }, { familyId: signedOut }, context) => {
      if (context.auth === null || context.userId === null) {
        return;
      }
      const queryKey = authQueryKeys.userSessions(context.auth, context.userId);
      if (!stoppedSandbox) {
        void queryClient.invalidateQueries({ queryKey });
        return;
      }
      void context.directory?.refresh();
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      // A sandbox stays listed for a moment after its stop is recorded, so a
      // read now would put the row back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ListUserSessionsResponse | null>(
        queryKey,
        (listed) =>
          listed && {
            sessions: listed.sessions.filter(
              ({ familyId: listedFamily }) => listedFamily !== signedOut,
            ),
          },
      );
    },
  });
}
