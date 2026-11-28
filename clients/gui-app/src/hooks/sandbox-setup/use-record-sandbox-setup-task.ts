import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSetupRecordTaskStartedRequest } from "@traycer/protocol/host/sandbox-setup";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useOptionalHostClient } from "@/lib/host/runtime";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

export function useRecordSandboxSetupTask() {
  const binding = useHostBinding();
  const client = useOptionalHostClient();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const environments = useEnvironmentListQuery(false).data?.environments;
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
    method: "sandboxSetup.recordTaskStarted",
    mapVariables: ({ request }) => request,
    options: {
      mutationKey: sandboxSetupQueryKeys.recordTaskStarted(),
      retry: false,
    },
  });
  return useCallback(
    (draftId: string | null, stage: StagedSandbox | null) => {
      if (
        binding === null ||
        client === null ||
        draftId === null ||
        stage === null
      )
        return undefined;
      const origin = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === draftId)?.sandboxSetupOrigin;
      if (origin === undefined) return undefined;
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
    [binding, client, environments, queryClient, recordTaskStarted, userId],
  );
}
