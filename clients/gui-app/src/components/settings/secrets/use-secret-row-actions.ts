import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import { EnvironmentTransportError } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentSecret,
  EnvironmentSecretsDestroyRequestV11,
  EnvironmentSecretsDestroyResponseV11,
} from "@traycer/protocol/host/environment-schemas";
import {
  invalidateEnvironmentReads,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import { useSecretsMayWriteNow } from "@/hooks/environment/team/use-environment-secret-access";
import { useSecretsListNow } from "@/hooks/environment/team/use-secrets-query";
import {
  useSecretsEnvironment,
  useSecretsOperationMutation,
  useSecretsRead,
  useSecretsWrite,
} from "@/hooks/environment/use-environment-secrets-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { mayHaveLanded } from "@/lib/environment/environment-cloud-calls";
import { settingsDetailsMutationKeys } from "@/lib/query-keys/settings-details-query-keys";
import { secretRemoveUnconfirmedMessage } from "@/lib/sandboxes/secrets-page-copy";

interface SecretRowTarget {
  readonly client: HostClient<HostRpcRegistry>;
  /** The secret by id, and its current version as the list last named it. */
  readonly secret: Pick<EnvironmentSecret, "secretId" | "currentVersionId">;
  readonly removing: boolean;
  /** Off, the versions are read only when `versions.refetch` asks. */
  readonly reads: boolean;
}

/** A secret's versions read, polled while its removal is unfinished. */
export function useSecretVersions(props: SecretRowTarget) {
  const { environmentId, resolved } = useSecretsEnvironment(props.client);
  const [polling, setPolling] = useState(props.removing);
  const versions = useSecretsRead({
    method: "environment.secrets.versions",
    params: { secretId: props.secret.secretId, environmentId },
    enabled: resolved && props.reads,
    poll: polling,
  });
  const removal = versions.data?.removal;
  const unfinished =
    removal?.outcome !== "destroyed" &&
    (props.removing || (removal !== undefined && removal !== null));
  if (polling !== unfinished) setPolling(unfinished);
  const currentVersion = versions.data?.versions.find(
    (version) => version.current,
  );
  // A freshly answered versions read owns the current id. A list id must not
  // override a response that says there is no current value left.
  const currentVersionId =
    versions.data === undefined
      ? props.secret.currentVersionId
      : (currentVersion?.versionId ?? null);
  return {
    environmentId,
    resolved,
    versions,
    currentVersionId,
  };
}

export const REMOVE_FAILED = "That didn't go through.";

/**
 * Whether `list` shows the secret removed. Only for a secret the page has
 * drawn from this list or an earlier one: a list that never named it says
 * nothing.
 */
export function removedIn(list: SecretsList, secretId: string): boolean {
  return (
    list.removed.some((removed) => removed.id === secretId) ||
    !list.secrets.some((secret) => secret.secretId === secretId)
  );
}

/**
 * Remove targets the current version, which authn revokes. When its answer is
 * lost the list decides: a secret it no longer names was removed, and one it
 * still names is a Remove that failed.
 */
export function useSecretRemove() {
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  const listNow = useSecretsListNow();
  const handOver = useEnvironmentHandOver();
  return useSecretsOperationMutation<
    EnvironmentSecretsDestroyResponseV11,
    EnvironmentSecretsDestroyRequestV11
  >({
    mutationKey: settingsDetailsMutationKeys.secretDestroy(),
    failedText: REMOVE_FAILED,
    mutationFn: async (request, send, sendFollowed) => {
      const { environmentId, secretId } = request;
      if (!mayWriteNow(environmentId)) throw new Error(REMOVE_FAILED);
      try {
        return await sendFollowed(
          "environment.secrets.destroy",
          request,
          (answer) =>
            answer.outcome === "refused"
              ? undefined
              : invalidateEnvironmentReads(queryClient, SECRET_READS),
        );
      } catch (error) {
        if (!mayHaveLanded(error)) throw error;
        const list =
          (await listNow.readNow(environmentId, () =>
            send("environment.secrets.list", { environmentId }),
          )) ?? listNow.lastRead(environmentId);
        if (list === null || !removedIn(list, secretId)) throw error;
        void invalidateEnvironmentReads(queryClient, [
          "environment.secrets.versions",
        ]);
        if (environmentId !== null) {
          void handOver(environmentId).catch(ignoreError);
        }
        return { outcome: "revoked" };
      }
    },
  });
}

/** What a failed Remove says: a lost answer names the key it left unconfirmed. */
export function secretRemoveErrorLine(error: Error, name: string): string {
  return error.cause instanceof EnvironmentTransportError
    ? secretRemoveUnconfirmedMessage(name)
    : error.message;
}

export function useSecretRowActions(props: Omit<SecretRowTarget, "reads">) {
  const versions = useSecretVersions({ ...props, reads: true });
  const mayWriteNow = useSecretsMayWriteNow();
  const verify = useSecretsWrite({
    method: "environment.secrets.verify",
    mutationKey: settingsDetailsMutationKeys.secretVerify(),
    failedText: "Couldn't check.",
    mayWrite: (request) => mayWriteNow(request.environmentId),
    onAnswer: () => undefined,
  });
  const remove = useSecretRemove();
  return { ...versions, verify, remove };
}
