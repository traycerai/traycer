import { useCallback, useRef, useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  SecretEditorProblem,
  SecretReplaceSubmission,
} from "@/components/settings/secrets/secret-inline-editor";
import { useEnvironmentSecretsReplaceValueMutation } from "@/hooks/environment/team/use-secret-value-mutations";
import type { HostRpcRegistry } from "@/lib/host";
import { replaceOutcome } from "@/lib/sandboxes/secret-replace-outcome";
import { SECRET_REPLACE_UNCONFIRMED } from "@/lib/sandboxes/secrets-page-copy";

export interface InlineSecretReplace {
  readonly isPending: boolean;
  readonly problem: SecretEditorProblem | null;
  readonly clearProblem: () => void;
  readonly replace: (
    input: SecretReplaceSubmission,
    onAccepted: () => void,
  ) => void;
}

/**
 * Replace from an inline editor; the value is read at dispatch. A thrown
 * answer may have landed: the editor keeps its pinned version, so a retry
 * answers stale instead of writing again. `clearProblem` never changes, and
 * `replace` changes only with `onChanged`.
 */
export function useInlineSecretReplace(
  client: HostClient<HostRpcRegistry>,
  onChanged: () => void,
): InlineSecretReplace {
  const draftRef = useRef("");
  const { isPending, mutateAsync } = useEnvironmentSecretsReplaceValueMutation(
    client,
    () => draftRef.current,
  );
  const [problem, setProblem] = useState<SecretEditorProblem | null>(null);
  const clearProblem = useCallback(() => setProblem(null), []);
  const replace = useCallback(
    (input: SecretReplaceSubmission, onAccepted: () => void): void => {
      const fail = (message: string): void =>
        setProblem({ kind: "validation", field: null, message });
      const run = async (): Promise<void> => {
        draftRef.current = input.value;
        try {
          const resolved = replaceOutcome(
            await mutateAsync({
              secretId: input.secretId,
              expectedVersionId: input.expectedVersionId,
            }),
          );
          if (resolved.kind === "accepted") {
            setProblem(null);
            onAccepted();
            onChanged();
            return;
          }
          fail(resolved.text);
          if (resolved.reread) onChanged();
        } catch {
          fail(SECRET_REPLACE_UNCONFIRMED);
          onChanged();
        } finally {
          draftRef.current = "";
        }
      };
      void run();
    },
    [mutateAsync, onChanged],
  );
  return { isPending, problem, clearProblem, replace };
}
