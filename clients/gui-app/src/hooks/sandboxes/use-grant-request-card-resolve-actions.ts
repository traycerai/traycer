import { useCallback, useRef } from "react";
import type { SecretRequestResolveVariables } from "@/hooks/sandboxes/use-secret-request-resolve-mutation";
import {
  useSecretRequestResolve,
  type CreateAndLinkDispatchSnapshot,
  type SecretRequestResolveOutcome,
} from "@/hooks/sandboxes/use-secret-request-resolve-mutation";
import {
  grantRequestDetailFromQuery,
  syncGrantRequestFromDetailRefetch,
  type SecretRequestDetailRefetch,
} from "@/components/notifications/grant-request-card-detail-refresh";
import { applyGrantRequestResolveOutcome } from "@/components/notifications/grant-request-card-resolve-effects";
import type { GrantRequestResolveRefusal } from "@/components/notifications/grant-request-card-body-model";
import {
  grantRequestAllowLinkedBody,
  grantRequestCreateAndLinkBody,
  grantRequestDeclineBody,
  grantRequestGitHubAcknowledgeBody,
  grantRequestLinkCandidateBody,
  rememberCreateAndLinkSnapshot,
} from "@/components/notifications/grant-request-card-resolve-submit";
import type { SecretRequestCanonicalDetail } from "@/lib/sandboxes/secret-request-view-model";
import type { SecretRequestCandidate } from "@/lib/sandboxes/secret-request-view-model";

type CardStep =
  | "summary"
  | "choose"
  | "create"
  | "github-inspect"
  | "linked-review";

function newOperationId(): string {
  return crypto.randomUUID();
}

export function useGrantRequestCardResolveActions(input: {
  readonly environmentId: string;
  readonly requestId: string;
  readonly userId: string | null;
  readonly deliveryUncertain: boolean;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly linkedAccessRevision: number | null;
  readonly detailRefetch: SecretRequestDetailRefetch;
  readonly clearTransient: () => void;
  readonly setDuplicateServerName: (name: string | null) => void;
  readonly remountCreateForm: () => void;
  readonly setStep: (step: CardStep) => void;
  readonly setChooserError: (message: string) => void;
  readonly setGithubError: (message: string | null) => void;
  readonly setRefusal: (refusal: GrantRequestResolveRefusal | null) => void;
  readonly clearChooserErrors: () => void;
}): {
  readonly busy: boolean;
  readonly submitResolve: (body: SecretRequestResolveVariables) => void;
  readonly runDecline: () => void;
  readonly runAllowLinked: () => void;
  readonly runCheckStatus: () => void;
  readonly runGitHubAcknowledge: () => void;
  readonly runSubmitCreateAndLink: (
    name: string,
    value: string,
    patterns: readonly string[],
  ) => void;
  readonly runConfirmCandidate: (candidate: SecretRequestCandidate) => void;
} {
  const createAndLinkSnapshotRef = useRef<CreateAndLinkDispatchSnapshot | null>(
    null,
  );
  const clearCreateAndLinkSnapshot = useCallback((): void => {
    createAndLinkSnapshotRef.current = null;
  }, []);
  const readCreateAndLinkSnapshot =
    useCallback((): CreateAndLinkDispatchSnapshot | null => {
      const snapshot = createAndLinkSnapshotRef.current;
      createAndLinkSnapshotRef.current = null;
      return snapshot;
    }, []);
  const resolve = useSecretRequestResolve(
    input.environmentId,
    input.requestId,
    readCreateAndLinkSnapshot,
  );

  const handleResolveOutcome = useCallback(
    (outcome: SecretRequestResolveOutcome): void => {
      applyGrantRequestResolveOutcome({
        outcome,
        clearTransient: input.clearTransient,
        clearCreateAndLinkSnapshot,
        clearChooserErrors: input.clearChooserErrors,
        setChooserError: input.setChooserError,
        setGithubError: input.setGithubError,
        setDuplicateServerName: input.setDuplicateServerName,
        remountCreateForm: input.remountCreateForm,
        setStep: input.setStep,
        setRefusal: input.setRefusal,
        refetchDetail: input.detailRefetch,
        userId: input.userId,
        environmentId: input.environmentId,
        requestId: input.requestId,
      });
    },
    [clearCreateAndLinkSnapshot, input],
  );

  const submitResolve = useCallback(
    (body: SecretRequestResolveVariables): void => {
      if (input.deliveryUncertain) {
        return;
      }
      resolve.mutate(body, {
        onSuccess: handleResolveOutcome,
        onSettled: clearCreateAndLinkSnapshot,
      });
    },
    [
      clearCreateAndLinkSnapshot,
      handleResolveOutcome,
      input.deliveryUncertain,
      resolve,
    ],
  );

  const runDecline = useCallback((): void => {
    if (input.canonical === null) {
      return;
    }
    const body = grantRequestDeclineBody(input.canonical, newOperationId());
    if (body === null) {
      return;
    }
    submitResolve(body);
  }, [input.canonical, submitResolve]);

  const runAllowLinked = useCallback((): void => {
    if (input.canonical === null || input.linkedAccessRevision === null) {
      return;
    }
    const body = grantRequestAllowLinkedBody({
      canonical: input.canonical,
      accessRevision: input.linkedAccessRevision,
      operationId: newOperationId(),
    });
    if (body === null) {
      return;
    }
    submitResolve(body);
  }, [input.canonical, input.linkedAccessRevision, submitResolve]);

  const runCheckStatus = useCallback((): void => {
    input.clearChooserErrors();
    input.setRefusal(null);
    void input.detailRefetch(undefined).then((result) => {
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
  }, [input]);

  const runGitHubAcknowledge = useCallback((): void => {
    if (input.canonical === null) {
      return;
    }
    const body = grantRequestGitHubAcknowledgeBody(
      input.canonical,
      newOperationId(),
    );
    if (body === null) {
      return;
    }
    submitResolve(body);
  }, [input.canonical, submitResolve]);

  const runSubmitCreateAndLink = useCallback(
    (name: string, value: string, patterns: readonly string[]): void => {
      if (input.canonical === null) {
        return;
      }
      const operationId = newOperationId();
      rememberCreateAndLinkSnapshot(createAndLinkSnapshotRef, {
        name,
        value,
        accessMode: "environment",
        patterns,
      });
      const body = grantRequestCreateAndLinkBody(input.canonical, operationId);
      if (body === null) {
        return;
      }
      submitResolve(body);
    },
    [input.canonical, submitResolve],
  );

  const runConfirmCandidate = useCallback(
    (candidate: SecretRequestCandidate): void => {
      if (input.canonical === null) {
        return;
      }
      const body = grantRequestLinkCandidateBody(
        input.canonical,
        candidate,
        newOperationId(),
      );
      if (body === null) {
        return;
      }
      submitResolve(body);
    },
    [input.canonical, submitResolve],
  );

  return {
    busy: resolve.isPending,
    submitResolve,
    runDecline,
    runAllowLinked,
    runCheckStatus,
    runGitHubAcknowledge,
    runSubmitCreateAndLink,
    runConfirmCandidate,
  };
}
