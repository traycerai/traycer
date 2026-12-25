import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { EnvironmentSecretRemoval } from "@traycer/protocol/host/environment-schemas";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import { SECRETS_NO_ANSWER_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import type { DetailsItemRetry } from "@/components/settings/details/details-drawer";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  invalidateEnvironmentReads,
  useAwaitedEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import { useSecretsOperationMutation } from "@/hooks/environment/use-environment-secrets-calls";
import { useSecretsMayWriteNow } from "@/hooks/environment/team/use-environment-secret-access";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { failedWriteLine } from "@/lib/environment/environment-cloud-calls";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  settingsDetailsMutationKeys,
  settingsDetailsQueryKeys,
} from "@/lib/query-keys/settings-details-query-keys";
import { secretChangeRefusalLine } from "@/lib/sandboxes/secret-change-refusal-copy";
import { removalWithFailures } from "@/components/settings/secrets/secret-removal-lines";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import { useWriteSlot } from "@/hooks/use-write-slot";

const RETRY_FAILED = "That didn't go through.";

/** Pending host copies only: broker cleanup slots are not hosts. */
function waitingHosts(
  removal: EnvironmentSecretRemoval | null,
): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const target of removal?.targets ?? []) {
    if (
      target.target === "host" &&
      target.state === "requested" &&
      target.hostId !== null
    ) {
      hosts.set(target.hostId, target.hostName || "a host");
    }
  }
  return hosts;
}

/** The versions contract omits failures; keep the same environment list's evidence. */
function hasKnownCleanupFailure(
  queryClient: QueryClient,
  subject: DetailsSubject,
  removal: EnvironmentSecretRemoval,
): boolean {
  const lists = queryClient.getQueriesData<SecretsList>({
    queryKey: hostQueryKeys.method(
      ENVIRONMENT_CLOUD_QUERY_SCOPE,
      "environment.secrets.list",
      { environmentId: subject.environmentId },
    ),
  });
  for (const [, list] of lists) {
    const listed =
      list?.removed.find((secret) => secret.id === subject.key)?.removal ??
      null;
    if (
      removalWithFailures(removal, listed).targets.some(
        (target) =>
          target.target === "host" &&
          target.state === "requested" &&
          target.failedAt !== null,
      )
    )
      return true;
  }
  return false;
}

/**
 * Retry an unfinished removal from its row or Details. Remove again on the
 * current version resumes authn's cleanup and sends a delta to retry failed
 * host work. A refusal stays beside the action; an unchanged wait is explained
 * after reading the removal again.
 */
export function useSecretRemovalRetry(): DetailsItemRetry {
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  const handOver = useAwaitedEnvironmentHandOver();
  // One mutation keeps the reads and destroy in sequence, with a shared
  // pending/refusal state.
  const retry = useSecretsOperationMutation<string | null, DetailsSubject>({
    mutationKey: settingsDetailsMutationKeys.secretRemovalRetry(),
    failedText: RETRY_FAILED,
    mutationFn: async (subject, send, _sendFollowed, sendAlone) => {
      const versions = await send("environment.secrets.versions", {
        environmentId: subject.environmentId,
        secretId: subject.key,
      });
      // The button may have rendered before the completion reached its list.
      // A fresh terminal answer is authoritative and must never re-run Remove.
      if (versions.removal?.outcome === "destroyed") return null;
      // The viewer may have lost the right to change keys during the read, by
      // role or by a newer capabilities answer, or the Retry's owner may be gone.
      if (!mayWriteNow(subject.environmentId)) return null;
      const before = waitingHosts(versions.removal);
      const current = versions.versions.find((version) => version.current);
      if (current === undefined) {
        throw new Error("There is no current version to remove.");
      }
      const answer = await sendAlone("environment.secrets.destroy", {
        environmentId: subject.environmentId,
        secretId: subject.key,
        versionId: current.versionId,
      }).catch((error: unknown) => {
        // Worded here: a failed read before it left nothing unconfirmed.
        throw new Error(
          failedWriteLine(
            error,
            SECRETS_NO_ANSWER_MESSAGE.change,
            RETRY_FAILED,
          ),
        );
      });
      const handedOver = handOver(subject.environmentId);
      if (answer.outcome === "refused") {
        throw new Error(
          secretChangeRefusalLine("destroy", answer.code) ?? RETRY_FAILED,
        );
      }
      if (before.size === 0) return null;
      // What the hosts did is read below, so they first read the removal.
      await handedOver;
      // The destroy succeeded. A failed confirmation read must still
      // invalidate the list, without reporting that the destroy failed.
      const after = await send("environment.secrets.versions", {
        environmentId: subject.environmentId,
        secretId: subject.key,
      }).catch(() => null);
      if (
        after === null ||
        after.removal === null ||
        after.removal.outcome === "destroyed"
      )
        return null;
      if (hasKnownCleanupFailure(queryClient, subject, after.removal))
        return null;
      const waiting = waitingHosts(after.removal);
      if (
        waiting.size === 0 ||
        waiting.size !== before.size ||
        [...waiting.keys()].some((id) => !before.has(id))
      )
        return null;
      if (waiting.size === 1) {
        return `Still waiting for ${[...waiting.values()][0]}. It deletes its copy the next time it's reachable.`;
      }
      return `Still waiting for ${waiting.size} hosts. They delete their copies the next time they're reachable.`;
    },
    // Read again after the hand-over: this press says what the hosts did.
    onSuccess: async (message) => {
      if (message !== null) toast(message);
      await Promise.all([
        invalidateEnvironmentReads(queryClient, SECRET_READS),
        queryClient.invalidateQueries({
          queryKey: settingsDetailsQueryKeys.all(),
        }),
      ]);
    },
  });
  const write = useWriteSlot<"retry">();
  return {
    // Taken at the press: a second press before the next render sends nothing.
    onRetry: (subject) => {
      const release = write.take("retry");
      if (release === null) return;
      void retry
        .mutateAsync(subject)
        .catch(() => undefined)
        .finally(release);
    },
    pending: write.holder !== null,
    error: retry.error?.message ?? null,
  };
}
