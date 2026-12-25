import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import {
  secretCardView,
  type SecretCardSave,
  type SecretCardView,
} from "@/components/chat/segments/request-secret-policy";
import type { RequestSession } from "@/components/chat/segments/use-request-session";
import { useInlineSecretReplace } from "@/components/settings/secrets/use-inline-secret-replace";
import { useEnvironmentSecretValueCreateMutation } from "@/hooks/environment/team/use-environment-secret-access";
import {
  useRequestedSecretPlace,
  type SecretEnvironment,
} from "@/hooks/environment/team/use-requested-secret";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { failedWriteLine } from "@/lib/environment/environment-cloud-calls";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import {
  secretCreateUnconfirmedMessage,
  secretNameTakenMessage,
} from "@/lib/sandboxes/secrets-page-copy";
import { noSavedSecretsView } from "@/stores/chats/saved-secrets";

const SAVE_FAILED = "Couldn't save this secret.";

type EnvironmentSave = Exclude<SecretCardSave, { kind: "this_machine" }>;

/** A typed value's save that did not go through, for the button it was for. */
interface SaveProblem {
  readonly on: EnvironmentSave["kind"];
  readonly line: string;
}

/** What an open secret card draws, and the presses it takes. */
export interface SecretRequestAnswer {
  readonly view: SecretCardView;
  /** The secret is saved, and the host has not answered yet. */
  readonly telling: boolean;
  /** A save in the environment is on its way. */
  readonly saving: boolean;
  readonly problem: string | null;
  /** Saves the typed value. `onSaved` runs once the environment holds it. */
  readonly save: (
    to: SecretCardSave,
    value: string,
    onSaved: () => void,
  ) => void;
  /** Answers with the secret the environment already holds. */
  readonly keep: (environment: SecretEnvironment) => void;
  readonly retry: () => void;
}

/** Answers the secret request `requestId`, whose place is read while `enabled`. */
export function useSecretRequestAnswer(input: {
  readonly requestId: string;
  readonly name: string;
  readonly session: RequestSession<"secret">;
  readonly enabled: boolean;
}): SecretRequestAnswer {
  const { requestId, name, session } = input;
  const scope = useChatAttachmentScope();
  const hostId = scope?.hostId ?? null;
  const savedSecrets = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    scope?.chatId ?? "",
    hostId,
  )?.savedSecrets;
  const { place, retry, reread } = useRequestedSecretPlace(
    hostId,
    input.enabled,
  );
  const saved = useStore(savedSecrets?.view ?? noSavedSecretsView);
  const { placeChanges } = saved;
  useEffect(() => {
    if (placeChanges > 0) reread();
  }, [placeChanges, reread]);

  const view = secretCardView({
    name,
    hostId,
    place,
    canTell: saved.canTell,
    environmentSecretsUsable: saved.environmentSecretsUsable,
  });
  const environmentId =
    view.save === null || view.save.kind === "this_machine"
      ? null
      : view.save.environment.environmentId;
  const slot = useWriteSlot<EnvironmentSave["kind"]>();
  const submitted = useSubmittedSecretInput<string>(SAVE_FAILED);
  const create = useEnvironmentSecretValueCreateMutation(
    environmentId,
    submitted.read,
  );
  const replace = useInlineSecretReplace(environmentId);
  const [problem, setProblem] = useState<SaveProblem | null>(null);

  const keep = (environment: SecretEnvironment): void =>
    savedSecrets?.tell(requestId, {
      environmentId: environment.environmentId,
      name,
    });
  /** The line to show, or null once the environment holds the value. */
  const write = async (
    to: EnvironmentSave,
    value: string,
  ): Promise<string | null> => {
    if (to.kind === "replace") {
      const answer = await replace({ ...to.target, value });
      return answer.kind === "accepted" ? null : answer.message;
    }
    submitted.set(value);
    const answer = await create.mutateAsync({
      name,
      valueId: Symbol(name),
      destinationPatterns: [],
    });
    switch (answer.kind) {
      case "created":
        return null;
      case "taken":
        return secretNameTakenMessage(name);
      case "refused":
        return answer.message;
    }
  };
  return {
    view,
    telling: saved.telling.has(requestId),
    saving: slot.holder !== null,
    problem:
      problem !== null && problem.on === view.save?.kind ? problem.line : null,
    save: (to, value, onSaved) => {
      if (to.kind === "this_machine") {
        session.provideRequestSecret(requestId, value);
        return;
      }
      const release = slot.take(to.kind);
      if (release === null) return;
      setProblem(null);
      void write(to, value)
        .catch((error: unknown) =>
          failedWriteLine(
            error,
            secretCreateUnconfirmedMessage(name),
            SAVE_FAILED,
          ),
        )
        .then((line) => {
          if (line === null) {
            onSaved();
            keep(to.environment);
            return;
          }
          setProblem({ on: to.kind, line });
          // What is saved now says which buttons the next press gets.
          retry();
        })
        .finally(release);
    },
    keep,
    retry,
  };
}
