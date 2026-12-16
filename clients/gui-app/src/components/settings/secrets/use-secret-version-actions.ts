import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useSecretsMayWriteNow } from "@/hooks/environment/team/use-environment-secret-access";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import {
  useSecretsEnvironment,
  useSecretsWrite,
} from "@/hooks/environment/use-environment-secrets-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { settingsDetailsMutationKeys } from "@/lib/query-keys/settings-details-query-keys";

export function useSecretVersionActions(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly onChanged: () => void;
}) {
  const { environmentId } = useSecretsEnvironment(props.client);
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  const reread = async (): Promise<void> => {
    await invalidateEnvironmentReads(queryClient, [
      "environment.secrets.versions",
      "environment.secrets.list",
    ]);
    props.onChanged();
  };
  const undo = useSecretsWrite({
    method: "environment.secrets.undo",
    mutationKey: settingsDetailsMutationKeys.secretUndo(),
    failedText: "That didn't go through.",
    mayWrite: (request) => mayWriteNow(request.environmentId),
    onSuccess: async (answer) => {
      if (answer.outcome !== "refused") await reread();
    },
  });
  const destroy = useSecretsWrite({
    method: "environment.secrets.destroy",
    mutationKey: settingsDetailsMutationKeys.secretDestroy(),
    failedText: "That didn't go through.",
    mayWrite: (request) => mayWriteNow(request.environmentId),
    onSuccess: async (answer) => {
      if (answer.outcome !== "refused") await reread();
    },
  });
  return { environmentId, undo, destroy };
}
