import { useCallback } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { SecretReplaceSubmission } from "@/components/settings/secrets/secret-inline-editor";
import { useEnvironmentSecretReplaceMutation } from "@/hooks/environment/team/use-environment-secret-access";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { failedWriteLine } from "@/lib/environment/environment-cloud-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { replaceOutcome } from "@/lib/sandboxes/secret-replace-outcome";
import { SECRET_REPLACE_UNCONFIRMED } from "@/lib/sandboxes/secrets-page-copy";

const REPLACE_FAILED = "Couldn't replace the value.";

/**
 * A replacement's answer for its form: accepted, or the line to show. A
 * stale answer also names the version now current, which the form targets
 * only when the person chooses to replace it anyway.
 */
export type InlineReplaceAnswer =
  | { readonly kind: "accepted" }
  | {
      readonly kind: "refused";
      readonly message: string;
      /** Null unless the answer was stale. */
      readonly stale: { readonly currentVersionId: string } | null;
    };

/**
 * Replace from an inline editor. The submitted value is read once at
 * dispatch and dropped when the request settles or the editor's owner
 * unmounts. A thrown answer may have landed: the form keeps the version it
 * compared against, so a retry answers stale instead of writing again.
 */
export function useInlineSecretReplace(
  client: HostClient<HostRpcRegistry>,
): (input: SecretReplaceSubmission) => Promise<InlineReplaceAnswer> {
  const {
    set: submitValue,
    read: readSubmittedValue,
    clear: clearSubmittedValue,
  } = useSubmittedSecretInput<string>(REPLACE_FAILED);
  const { mutateAsync } = useEnvironmentSecretReplaceMutation(
    client,
    readSubmittedValue,
  );
  return useCallback(
    async (input: SecretReplaceSubmission): Promise<InlineReplaceAnswer> => {
      submitValue(input.value);
      try {
        const answer = await mutateAsync({
          secretId: input.secretId,
          expectedVersionId: input.expectedVersionId,
        });
        if ("kind" in answer) {
          return { ...answer, stale: null };
        }
        const resolved = replaceOutcome(answer);
        if (resolved.kind === "accepted") return resolved;
        return {
          kind: "refused",
          message: resolved.text,
          stale:
            answer.outcome === "stale"
              ? { currentVersionId: answer.currentVersionId }
              : null,
        };
      } catch (error) {
        return {
          kind: "refused",
          message: failedWriteLine(
            error,
            SECRET_REPLACE_UNCONFIRMED,
            REPLACE_FAILED,
          ),
          stale: null,
        };
      } finally {
        clearSubmittedValue();
      }
    },
    [clearSubmittedValue, mutateAsync, submitValue],
  );
}
