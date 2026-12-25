import { useCallback, useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  SecretEditorProblem,
  SecretReplaceSubmission,
} from "@/components/settings/secrets/secret-inline-editor";
import { useEnvironmentSecretReplaceMutation } from "@/hooks/environment/team/use-environment-secret-access";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import type { HostRpcRegistry } from "@/lib/host";
import { replaceOutcome } from "@/lib/sandboxes/secret-replace-outcome";
import { SECRET_REPLACE_UNCONFIRMED } from "@/lib/sandboxes/secrets-page-copy";

interface InlineSecretReplace {
  readonly problem: SecretEditorProblem | null;
  readonly clearProblem: () => void;
  /** Settles once the answer has been handled. */
  readonly replace: (
    input: SecretReplaceSubmission,
    onAccepted: () => void,
  ) => Promise<void>;
  /** The version the form compares against; null while none is pinned. */
  readonly pinnedVersionId: string | null;
  readonly pin: (versionId: string | null) => void;
}

/**
 * Replace from an inline editor. The submitted value is read once at
 * dispatch and dropped when the request settles or the editor's owner
 * unmounts. `onAccepted` runs with authn's answer, before the computers and
 * the list catch up. A thrown answer may have landed: the editor keeps its
 * pinned version, so a retry answers stale instead of writing again. A stale
 * answer names the current version, and the pin takes it: the person was
 * just told the value changed. `clearProblem` and `pin` never change.
 */
export function useInlineSecretReplace(
  client: HostClient<HostRpcRegistry>,
): InlineSecretReplace {
  const {
    set: submitValue,
    read: readSubmittedValue,
    clear: clearSubmittedValue,
  } = useSubmittedSecretInput<string>(SECRET_REPLACE_UNCONFIRMED);
  const { mutateAsync } = useEnvironmentSecretReplaceMutation(
    client,
    readSubmittedValue,
  );
  const [problem, setProblem] = useState<SecretEditorProblem | null>(null);
  const [pinnedVersionId, pin] = useState<string | null>(null);
  const clearProblem = useCallback(() => setProblem(null), []);
  const replace = useCallback(
    (input: SecretReplaceSubmission, onAccepted: () => void): Promise<void> => {
      const fail = (message: string): void =>
        setProblem({ kind: "validation", field: null, message });
      const run = async (): Promise<void> => {
        submitValue(input.value);
        try {
          const answer = await mutateAsync({
            secretId: input.secretId,
            expectedVersionId: input.expectedVersionId,
          });
          if ("kind" in answer) {
            fail(answer.message);
            return;
          }
          const resolved = replaceOutcome(answer);
          if (resolved.kind === "accepted") {
            setProblem(null);
            onAccepted();
            return;
          }
          fail(resolved.text);
          if (answer.outcome === "stale") pin(answer.currentVersionId);
        } catch {
          fail(SECRET_REPLACE_UNCONFIRMED);
        } finally {
          clearSubmittedValue();
        }
      };
      return run();
    },
    [clearSubmittedValue, mutateAsync, submitValue],
  );
  return { problem, clearProblem, replace, pinnedVersionId, pin };
}
