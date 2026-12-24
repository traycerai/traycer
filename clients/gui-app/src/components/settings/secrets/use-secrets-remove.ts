import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  removeSecrets,
  type SecretRemoveResult,
  type SecretRemoveTarget,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  REMOVE_FAILED,
  removedIn,
  secretRemoveErrorLine,
} from "@/components/settings/secrets/use-secret-row-actions";
import {
  invalidateEnvironmentReads,
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import {
  useSecretsMayWriteNow,
  type SecretAccessFields,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useSecretsListNow } from "@/hooks/environment/team/use-secrets-query";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import {
  environmentCloudHostError,
  mayHaveLanded,
} from "@/lib/environment/environment-cloud-calls";
import { askSecretsList } from "@/lib/environment/secrets-list-asks";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { settingsDetailsMutationKeys } from "@/lib/query-keys/settings-details-query-keys";
import { secretChangeRefusalLine } from "@/lib/sandboxes/secret-change-refusal-copy";
import { SECRET_REMOVE_STALE } from "@/lib/sandboxes/secrets-page-copy";

/** A secret as its row named it when the person asked to remove it. */
export interface SecretToRemove extends SecretRemoveTarget {
  readonly name: string;
  readonly mode: SecretAccessFields["accessMode"];
}

/** What a confirmation names and its Remove sends, fixed as it opens. */
export interface SecretsRemoval {
  readonly environmentId: string;
  /** How many secrets one request takes. */
  readonly max: number;
  readonly secrets: readonly SecretToRemove[];
}

/** By secret: null once it was removed, else the line that says why not. */
export type SecretsRemoveLines = ReadonlyMap<string, string | null>;

function lineOf(result: SecretRemoveResult): string | null {
  switch (result.outcome) {
    case "revoked":
      return null;
    case "stale":
      return SECRET_REMOVE_STALE;
    case "refused":
      return secretChangeRefusalLine("destroy", result.code) ?? REMOVE_FAILED;
    case "not_found":
      return REMOVE_FAILED;
  }
}

function failureLine(error: unknown, name: string): string {
  const failure = environmentCloudHostError(
    "environment.secrets.destroy",
    error,
  );
  return failure instanceof Error
    ? secretRemoveErrorLine(failure, name)
    : REMOVE_FAILED;
}

/**
 * Removes the confirmed secrets, `max` to a request and one request after
 * another. Each request asks again, just before it is sent, whether this
 * viewer may still change keys, and stands on its own: one that fails leaves
 * its own secrets with why, and the next is still sent. A lost answer is
 * settled by the list, as one Remove's is. The mutation settles once the list
 * has been read again, so a removed secret's row is gone by then.
 */
export function useSecretsRemove(): UseMutationResult<
  SecretsRemoveLines,
  HostRpcError,
  SecretsRemoval
> {
  const press = useCloudSavePress();
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  const listNow = useSecretsListNow();
  const handOver = useEnvironmentHandOver();

  const settleLost = async (
    cloud: EnvironmentCloud,
    environmentId: string,
    error: unknown,
    secrets: readonly SecretToRemove[],
  ): Promise<SecretsRemoveLines> => {
    const list =
      (await listNow.readNow(environmentId, () =>
        askSecretsList(cloud, environmentId),
      )) ?? listNow.lastRead(environmentId);
    void invalidateEnvironmentReads(queryClient, [
      "environment.secrets.versions",
    ]);
    void handOver(environmentId).catch(ignoreError);
    return new Map(
      secrets.map(({ secretId, name }) => [
        secretId,
        list !== null && removedIn(list, secretId)
          ? null
          : failureLine(error, name),
      ]),
    );
  };

  return usePressCapturedMutation<
    SecretsRemoveLines,
    HostRpcError,
    SecretsRemoval,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: settingsDetailsMutationKeys.secretsRemove(),
    mutationFn: ({ environmentId, max, secrets }, pressed) =>
      onPressedSignIn(
        pressed,
        "environment.secrets",
        REMOVE_FAILED,
        async (cloud) => {
          cloudVerdictPreflight("environment.secrets.destroy")();
          if (cloud === null) {
            throw hostClientUnavailableError("environment.secrets.destroy");
          }
          const lines = new Map<string, string | null>();
          let listRead: Promise<void> = Promise.resolve();
          for (let sent = 0; sent < secrets.length; sent += max) {
            const batch = secrets.slice(sent, sent + max);
            try {
              if (!mayWriteNow(environmentId)) throw new Error(REMOVE_FAILED);
              const results = await removeSecrets(cloud, environmentId, batch);
              listRead = invalidateEnvironmentReads(queryClient, SECRET_READS);
              void handOver(environmentId).catch(ignoreError);
              for (const result of results) {
                lines.set(result.secretId, lineOf(result));
              }
            } catch (error) {
              const settled = mayHaveLanded(error)
                ? await settleLost(cloud, environmentId, error, batch)
                : batch.map(
                    ({ secretId, name }) =>
                      [secretId, failureLine(error, name)] as const,
                  );
              for (const [secretId, line] of settled) lines.set(secretId, line);
            }
          }
          await listRead;
          return lines;
        },
      ),
  });
}
