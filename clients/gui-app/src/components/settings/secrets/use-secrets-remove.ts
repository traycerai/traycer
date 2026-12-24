import { useQueryClient } from "@tanstack/react-query";
import {
  removeSecrets,
  type SecretRemoveResult,
  type SecretRemoveTarget,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  REMOVE_FAILED,
  secretRemoveErrorLine,
} from "@/components/settings/secrets/use-secret-row-actions";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import {
  invalidateEnvironmentReads,
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import {
  useSecretsRefusedNow,
  type SecretAccessFields,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useSecretsListNow } from "@/hooks/environment/team/use-secrets-query";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import {
  environmentCloudHostError,
  mayHaveLanded,
} from "@/lib/environment/environment-cloud-calls";
import { askSecretsList } from "@/lib/environment/secrets-list-asks";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { settingsDetailsMutationKeys } from "@/lib/query-keys/settings-details-query-keys";
import { secretChangeRefusalLine } from "@/lib/sandboxes/secret-change-refusal-copy";
import { SECRET_REMOVE_STALE } from "@/lib/sandboxes/secrets-page-copy";
import {
  secretsRemoveRunOf,
  useSecretsRemoveRunsStore,
} from "@/stores/settings/secrets-remove-runs-store";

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

/** Why each secret the server did not say it removed was left. */
type SecretsRemoveLines = ReadonlyMap<string, string>;

/** Null for a removed secret, else why it was left. */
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
 * Starts removing the confirmed secrets; false, sending nothing, while the
 * environment has a run in flight. A confirmed run finishes: `max` secrets to a
 * request, one request after another until all are sent, whether or not the
 * page is still open. The run and what it left are kept by environment
 * (`secrets-remove-runs-store.ts`), so a page opened during or after it shows
 * what the first one would have.
 *
 * After each request that landed, or may have, the list is read again by a read
 * no other read of the page can end early, and the next request waits for it.
 * Just before each is sent, the right to change keys is asked again: as the
 * open page has it, else as the last one had it, and by the server's last word.
 * Each stands on its own: one that fails leaves its own secrets with why, and
 * the next is still sent. A lost answer calls nothing removed: its secrets are
 * left with why, and the page draws only those the list still names.
 */
export function useSecretsRemove(): (removal: SecretsRemoval) => boolean {
  const press = useCloudSavePress();
  const queryClient = useQueryClient();
  const signIn = useSignInLifetime();
  const refusedNow = useSecretsRefusedNow();
  const listNow = useSecretsListNow();
  const handOver = useEnvironmentHandOver();

  const mayRemoveNow = (environmentId: string): boolean =>
    secretsRemoveRunOf(
      useSecretsRemoveRunsStore.getState(),
      signIn,
      environmentId,
    ).mayEdit && !refusedNow(environmentId);

  const readAgain = async (
    cloud: EnvironmentCloud,
    environmentId: string,
  ): Promise<void> => {
    void invalidateEnvironmentReads(queryClient, [
      "environment.secrets.versions",
      "environment.secrets.rotation",
    ]);
    void handOver(environmentId).catch(ignoreError);
    const list = await listNow.readNow(environmentId, () =>
      askSecretsList(cloud, environmentId),
    );
    // The page's own read then says that the list can't be read, or reads it.
    if (list === null) {
      void invalidateEnvironmentReads(queryClient, [
        "environment.secrets.list",
      ]);
    }
  };

  const { mutateAsync } = usePressCapturedMutation<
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
          const lines = new Map<string, string>();
          const removeBatch = async (
            batch: readonly SecretToRemove[],
          ): Promise<void> => {
            if (!mayRemoveNow(environmentId)) {
              for (const { secretId } of batch) {
                lines.set(secretId, REMOVE_FAILED);
              }
              return;
            }
            try {
              const results = await removeSecrets(cloud, environmentId, batch);
              for (const result of results) {
                const line = lineOf(result);
                if (line !== null) lines.set(result.secretId, line);
              }
            } catch (error) {
              for (const { secretId, name } of batch) {
                lines.set(secretId, failureLine(error, name));
              }
              if (!mayHaveLanded(error)) return;
            }
            await readAgain(cloud, environmentId);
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

  return (removal) => {
    const { environmentId, secrets } = removal;
    const runs = useSecretsRemoveRunsStore.getState();
    const ids = secrets.map(({ secretId }) => secretId);
    if (!runs.begin(signIn, environmentId, ids)) return false;
    void mutateAsync(removal)
      .catch(
        (error: Error): SecretsRemoveLines =>
          new Map(
            secrets.map(({ secretId, name }) => [
              secretId,
              secretRemoveErrorLine(error, name),
            ]),
          ),
      )
      .then((lines) => runs.settle(signIn, environmentId, lines));
    return true;
  };
}
