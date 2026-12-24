import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  removeSecrets,
  type SecretRemoveResult,
  type SecretRemoveTarget,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  REMOVE_FAILED,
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
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import {
  environmentCloudHostError,
  mayHaveLanded,
} from "@/lib/environment/environment-cloud-calls";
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

/**
 * By secret: null once the server said it is removed, else the line that says
 * why not, for as long as the list still names the secret.
 */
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
 * another, each sent once the list has been read again after the one before.
 * Each request asks again, just before it is sent, whether this viewer may
 * still change keys, and stands on its own: one that fails leaves its own
 * secrets with why, and the next is still sent. A lost answer reads the list
 * too, and calls nothing removed: its secrets are left with why, and the
 * selection keeps only those the list still names. By the time the mutation
 * settles, a removed secret's row is gone.
 */
export function useSecretsRemove(): UseMutationResult<
  SecretsRemoveLines,
  HostRpcError,
  SecretsRemoval
> {
  const press = useCloudSavePress();
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  const handOver = useEnvironmentHandOver();

  const readAgain = async (environmentId: string): Promise<void> => {
    const read = invalidateEnvironmentReads(queryClient, SECRET_READS);
    void handOver(environmentId).catch(ignoreError);
    await read;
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
          const removeBatch = async (
            batch: readonly SecretToRemove[],
          ): Promise<void> => {
            try {
              if (!mayWriteNow(environmentId)) throw new Error(REMOVE_FAILED);
              const results = await removeSecrets(cloud, environmentId, batch);
              for (const result of results) {
                lines.set(result.secretId, lineOf(result));
              }
            } catch (error) {
              for (const { secretId, name } of batch) {
                lines.set(secretId, failureLine(error, name));
              }
              if (!mayHaveLanded(error)) return;
            }
            await readAgain(environmentId);
          };
          const batches = Array.from(
            { length: Math.ceil(secrets.length / max) },
            (_, index) => secrets.slice(index * max, (index + 1) * max),
          );
          await batches.reduce(
            (before, batch) => before.then(() => removeBatch(batch)),
            Promise.resolve(),
          );
          return lines;
        },
      ),
  });
}
