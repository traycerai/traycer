import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentSecret,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import { useSecretsMayWriteNow } from "@/hooks/environment/team/use-environment-secret-access";
import {
  useSecretsEnvironment,
  useSecretsRead,
  useSecretsWrite,
} from "@/hooks/environment/use-environment-secrets-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { settingsDetailsMutationKeys } from "@/lib/query-keys/settings-details-query-keys";

interface SecretRowTarget {
  readonly client: HostClient<HostRpcRegistry>;
  /** The secret by id, and its current version as the list last named it. */
  readonly secret: Pick<EnvironmentSecret, "secretId" | "currentVersionId">;
  readonly removing: boolean;
}

/**
 * The current version by the newer of the list and a versions read, either of
 * which may be the older answer. Only a read that records the list's version
 * superseded or destroyed came after it, and then its own current version or
 * its absence stands. Any other read may predate the list: one that never saw
 * that version, or saw it still pending. A list that names no current value
 * is never overruled: nothing is offered against a value that may be gone.
 */
export function latestCurrentVersionId(
  listed: Pick<EnvironmentSecret, "currentVersionId">,
  read: { readonly versions: readonly SecretVersion[] } | undefined,
): string | null {
  if (read === undefined || listed.currentVersionId === null) {
    return listed.currentVersionId;
  }
  const seen = read.versions.find(
    (version) => version.versionId === listed.currentVersionId,
  );
  const replaced =
    seen !== undefined &&
    (seen.supersededAt !== null || seen.destroyedAt !== null);
  if (!replaced) return listed.currentVersionId;
  return read.versions.find((version) => version.current)?.versionId ?? null;
}

/** A secret's versions read, polled while its removal is unfinished. */
export function useSecretVersions(props: SecretRowTarget) {
  const { environmentId, resolved } = useSecretsEnvironment(props.client);
  const [polling, setPolling] = useState(props.removing);
  const versions = useSecretsRead({
    method: "environment.secrets.versions",
    params: { secretId: props.secret.secretId, environmentId },
    enabled: resolved,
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
    currentVersion,
    currentVersionId,
  };
}

/** Remove targets the current version, which authn revokes. */
export function useSecretRemove() {
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  return useSecretsWrite({
    method: "environment.secrets.destroy",
    mutationKey: settingsDetailsMutationKeys.secretDestroy(),
    failedText: "That didn't go through.",
    mayWrite: (request) => mayWriteNow(request.environmentId),
    onSuccess: async (answer) => {
      if (answer.outcome !== "refused") {
        await invalidateEnvironmentReads(queryClient, SECRET_READS);
      }
    },
  });
}

export function useSecretRowActions(props: SecretRowTarget) {
  const versions = useSecretVersions(props);
  const mayWriteNow = useSecretsMayWriteNow();
  const verify = useSecretsWrite({
    method: "environment.secrets.verify",
    mutationKey: settingsDetailsMutationKeys.secretVerify(),
    failedText: "Couldn't check.",
    mayWrite: (request) => mayWriteNow(request.environmentId),
  });
  const remove = useSecretRemove();
  return { ...versions, verify, remove };
}
