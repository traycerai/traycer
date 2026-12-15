import type { SecretRequestResolveOutcome } from "@/hooks/sandboxes/use-secret-request-resolve-mutation";
import {
  grantRequestDetailFromQuery,
  syncGrantRequestFromDetailRefetch,
  type SecretRequestDetailRefetch,
} from "@/components/notifications/grant-request-card-detail-refresh";
import { secretNameTakenChooserError } from "@/components/notifications/secret-grant-request-card-resolve-outcome";
import {
  isStaleGrantRequestConflict,
  type GrantRequestResolveRefusal,
} from "@/components/notifications/grant-request-card-body-model";

type CardStep =
  | "summary"
  | "choose"
  | "create"
  | "github-inspect"
  | "linked-review";

export function applyGrantRequestResolveOutcome(input: {
  readonly outcome: SecretRequestResolveOutcome;
  readonly clearTransient: () => void;
  readonly clearCreateAndLinkSnapshot: () => void;
  readonly clearChooserErrors: () => void;
  readonly setChooserError: (message: string) => void;
  readonly setGithubError: (message: string | null) => void;
  readonly setDuplicateServerName: (name: string | null) => void;
  readonly remountCreateForm: () => void;
  readonly setStep: (step: CardStep) => void;
  readonly setRefusal: (refusal: GrantRequestResolveRefusal | null) => void;
  readonly refetchDetail: SecretRequestDetailRefetch;
  readonly userId: string | null;
  readonly environmentId: string;
  readonly requestId: string;
}): void {
  const { outcome } = input;
  if (outcome.kind === "settled") {
    input.clearTransient();
    input.clearCreateAndLinkSnapshot();
    input.clearChooserErrors();
    return;
  }
  if (outcome.kind === "validation-error") {
    input.clearCreateAndLinkSnapshot();
    input.setChooserError(outcome.message);
    input.setGithubError(null);
    return;
  }
  if (outcome.kind === "gone" || outcome.kind === "unauthorized") {
    input.clearTransient();
    input.clearCreateAndLinkSnapshot();
    input.clearChooserErrors();
    input.setRefusal(outcome.kind);
    return;
  }
  if (outcome.kind !== "conflict") {
    return;
  }
  if (outcome.code === "secret_name_taken") {
    input.setDuplicateServerName(outcome.existingSecretName);
    input.remountCreateForm();
    input.setChooserError(secretNameTakenChooserError(outcome));
    input.setStep("create");
    return;
  }
  if (isStaleGrantRequestConflict(outcome)) {
    void input.refetchDetail(undefined).then((result) => {
      const detail = grantRequestDetailFromQuery(result.data);
      if (detail === null) {
        return;
      }
      syncGrantRequestFromDetailRefetch({
        userId: input.userId,
        environmentId: input.environmentId,
        requestId: input.requestId,
        detail,
      });
    });
  }
  input.setChooserError(outcome.message);
  input.setGithubError(outcome.message);
}
