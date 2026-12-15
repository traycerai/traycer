import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { SandboxGrantRequestResolveRequest } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { SandboxGrantRequestDetailResponse } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { invalidateSecretGrantRequests } from "@/hooks/notifications/use-secret-grant-requests-reader";
import {
  beginSecretRequestInFlight,
  clearSecretRequestUncertain,
  endSecretRequestInFlight,
  recordSecretRequestTerminal,
  recordSecretRequestUncertain,
} from "@/lib/sandboxes/secret-request-state";
import { recordSecretGrantRequestSettled } from "@/stores/notifications/secret-grant-requests-store";
import { isTerminalSecretRequestDecision } from "@/lib/notifications/secrets-notification-detail";

export type CreateAndLinkDispatchSnapshot = {
  readonly name: string;
  readonly value: string;
  readonly accessMode: "environment";
  readonly patterns: readonly string[];
};

export type SecretRequestResolveVariables =
  | Exclude<SandboxGrantRequestResolveRequest, { action: "create-and-link" }>
  | {
      readonly action: "create-and-link";
      readonly operationId: string;
      readonly revision: string;
      readonly hostId: string;
    };

export type SecretRequestResolveOutcome =
  | {
      readonly kind: "settled";
      readonly detail: SandboxGrantRequestDetailResponse;
      readonly replayed: boolean;
    }
  | {
      readonly kind: "conflict";
      readonly detail: SandboxGrantRequestDetailResponse | null;
      readonly code: string;
      readonly message: string;
      readonly existingSecretName: string | null;
    }
  | { readonly kind: "validation-error"; readonly message: string }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "gone" }
  | { readonly kind: "network-error" };

function resolveRequestBody(
  variables: SecretRequestResolveVariables,
  readCreateAndLinkSnapshot: () => CreateAndLinkDispatchSnapshot | null,
): SandboxGrantRequestResolveRequest {
  if (variables.action !== "create-and-link") {
    return variables;
  }
  const staged = readCreateAndLinkSnapshot();
  if (staged === null) {
    throw new Error("The secret value is no longer available. Try again.");
  }
  return {
    action: "create-and-link",
    operationId: variables.operationId,
    revision: variables.revision,
    hostId: variables.hostId,
    name: staged.name,
    value: staged.value,
    accessMode: staged.accessMode,
    patterns: [...staged.patterns],
  };
}

function isValidationHttpFailure(detail: string): boolean {
  return detail.includes("HTTP 422") || detail.includes("HTTP 400");
}

export function useSecretRequestResolve(
  environmentId: string,
  requestId: string,
  readCreateAndLinkSnapshot: () => CreateAndLinkDispatchSnapshot | null,
): UseMutationResult<
  SecretRequestResolveOutcome,
  Error,
  SecretRequestResolveVariables
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const press = useWritePress();
  const userId = useAuthStore(signedInUserId);
  return usePressCapturedMutation(press, {
    mutationKey: sandboxMutationKeys.resolveSecretRequest(userId, requestId),
    mutationFn: (
      variables: SecretRequestResolveVariables,
      write: WritePress,
    ): Promise<SecretRequestResolveOutcome> =>
      onWritePress(
        write,
        "sandboxes.secretRequests.resolve",
        "Couldn't record your decision.",
        async (): Promise<SecretRequestResolveOutcome> => {
          if (binding === null) {
            throw new Error("Sign in to answer this request.");
          }
          const body = resolveRequestBody(variables, readCreateAndLinkSnapshot);
          beginSecretRequestInFlight({
            userId,
            environmentId,
            requestId,
            action: body.action,
          });
          try {
            const result = await binding.auth.resolveGrantRequest(
              environmentId,
              requestId,
              body,
            );
            clearSecretRequestUncertain({
              userId,
              environmentId,
              requestId,
            });
            switch (result.kind) {
              case "ok": {
                syncSecretRequestTerminalFromDetail({
                  userId,
                  environmentId,
                  detail: result.body.request,
                });
                void queryClient.invalidateQueries({
                  queryKey: sandboxQueryKeys.grantsAll(),
                });
                invalidateSecretGrantRequests(queryClient);
                void queryClient.invalidateQueries({
                  queryKey: sandboxQueryKeys.secretRequestsAll(),
                });
                return {
                  kind: "settled",
                  detail: result.body.request,
                  replayed: result.body.replayed,
                };
              }
              case "conflict":
                if (result.body.request !== null) {
                  syncSecretRequestTerminalFromDetail({
                    userId,
                    environmentId,
                    detail: result.body.request,
                  });
                }
                void queryClient.setQueryData(
                  sandboxQueryKeys.secretRequestDetail(binding.auth, userId, {
                    environmentId,
                    requestId,
                    hostId: result.body.request?.hostId ?? null,
                  }),
                  result.body.request === null
                    ? undefined
                    : { kind: "ok", detail: result.body.request },
                );
                return {
                  kind: "conflict",
                  detail: result.body.request,
                  code: result.body.code,
                  message: result.body.message,
                  existingSecretName: result.body.existingSecret?.name ?? null,
                };
              case "not-found":
                return { kind: "gone" };
              case "unauthorized":
                return { kind: "unauthorized" };
              case "network-error":
                if (isValidationHttpFailure(result.detail)) {
                  return {
                    kind: "validation-error",
                    message:
                      "That answer did not pass validation. Check the fields and try again.",
                  };
                }
                recordSecretRequestUncertain({
                  userId,
                  environmentId,
                  requestId,
                  subject: body.action,
                });
                throw new Error(
                  "Couldn't reach Traycer. Try again in a moment.",
                );
            }
          } finally {
            endSecretRequestInFlight({ userId, environmentId, requestId });
          }
        },
      ),
    onError: (error) => {
      toastFromAuthError(error, "Couldn't record your decision.");
    },
  });
}

export function syncSecretRequestTerminalFromDetail(input: {
  readonly userId: string | null;
  readonly environmentId: string | null;
  readonly detail: SandboxGrantRequestDetailResponse;
}): void {
  if (!isTerminalSecretRequestDecision(input.detail.status)) return;
  const linked = input.detail.linkedSecret;
  recordSecretRequestTerminal({
    userId: input.userId,
    environmentId: input.environmentId,
    requestId: input.detail.requestId,
    status: input.detail.status,
    resolutionKind: input.detail.resolutionKind,
    secretName: linked?.name ?? null,
    linkedAccessMode: linked?.accessMode ?? null,
    linkedPatterns: linked === null ? null : [...linked.patterns],
    decidedBy: input.detail.decidedBy,
    settledAt: Date.now(),
  });
  recordSecretGrantRequestSettled({
    userId: input.userId,
    requestId: input.detail.requestId,
    environmentId: input.environmentId,
    status: input.detail.status,
    decidedBy: input.detail.decidedBy,
    resolutionKind: input.detail.resolutionKind,
    secretName: linked?.name ?? null,
    settledAt: Date.now(),
  });
}
