import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSetupRecordTaskStartedRequest } from "@traycer/protocol/host/sandbox-setup";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useOptionalHostClient } from "@/lib/host/runtime";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const recordMethod = "sandboxSetup.recordTaskStarted";

export function useRecordSandboxSetupTask(draftId: string | null) {
  const binding = useHostBinding();
  const client = useOptionalHostClient();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const environments = useEnvironmentListQuery(false).data?.environments;
  const origin = useLandingDraftStore(
    (state) =>
      state.drafts.find(({ id }) => id === draftId)?.sandboxSetupOrigin,
  );
  const originSupportsRecord = useHostSupportsMethod(
    origin?.hostId ?? null,
    recordMethod,
  );
  const { mutate: recordTaskStarted } = useHostMutation<
    HostRpcRegistry,
    "sandboxSetup.recordTaskStarted",
    unknown,
    {
      readonly originClient: HostClient<HostRpcRegistry>;
      readonly request: SandboxSetupRecordTaskStartedRequest;
    }
  >({
    client: ({ originClient }) => originClient,
    method: recordMethod,
    requiredHostMethodVersion: () => ({
      method: recordMethod,
      version: { major: 1, minor: 0 },
    }),
    mapVariables: ({ request }) => request,
    options: {
      mutationKey: sandboxSetupQueryKeys.recordTaskStarted(),
      retry: false,
      onError: (error) => toastFromHostError(error, setupErrorText.save),
    },
  });
  return useCallback(
    (stage: StagedSandbox | null) => {
      if (
        binding === null ||
        client === null ||
        origin === undefined ||
        !originSupportsRecord ||
        stage === null
      )
        return undefined;
      const { target } = stage;
      const matches =
        target.kind === "existing"
          ? queryClient
              .getQueryData<SandboxListResponse>(
                sandboxQueryKeys.list(binding.auth, userId),
              )
              ?.sandboxes.some(
                (sandbox) =>
                  sandbox.id === target.sandboxId &&
                  sandbox.environmentId === origin.environmentId,
              ) === true
          : environments?.some((environment) => {
              if (environment.environmentId !== origin.environmentId)
                return false;
              return target.configuration.kind === "personal"
                ? environment.ownerKind === "user" &&
                    environment.ownerId === userId
                : environment.ownerKind === "organization" &&
                    environment.ownerId === target.configuration.teamId;
            }) === true;
      if (!matches) return undefined;
      const signIn = binding.auth.environmentCloud();
      return (setupEpicId: string) => {
        if (!signIn.onOriginSignIn()) return;
        const host = binding.directory.findById(origin.hostId);
        if (host === null) return;
        const originClient = buildDialableHostClient(client, host);
        if (originClient === null) return;
        recordTaskStarted({
          originClient,
          request: {
            epicId: origin.epicId,
            repository: origin.repository,
            setupEpicId,
          },
        });
      };
    },
    [
      binding,
      client,
      environments,
      origin,
      originSupportsRecord,
      queryClient,
      recordTaskStarted,
      userId,
    ],
  );
}
