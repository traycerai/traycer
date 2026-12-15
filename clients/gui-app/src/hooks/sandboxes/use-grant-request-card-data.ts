import { useMemo, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  grantRequestCardDerivedFields,
  grantRequestDetailFailure,
  type GrantRequestCardStep,
  type GrantRequestDetailFailure,
  type GrantRequestResolveRefusal,
} from "@/components/notifications/grant-request-card-body-model";
import {
  useSecretRequestDetailQuery,
  type SecretRequestDetailQueryResult,
} from "@/hooks/sandboxes/use-secret-request-detail-query";
import {
  useSecretRequestServerCapabilitiesQuery,
  type SecretRequestEnvironmentCapabilities,
} from "@/hooks/sandboxes/use-secret-request-environment-capabilities-query";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import { mapGrantRequestDetailResponse } from "@/lib/sandboxes/secret-grant-request-canonical";
import { useSecretGrantRequestTransient } from "@/lib/sandboxes/secret-grant-request-transient";
import {
  useSecretRequestSharedState,
  type SecretRequestSharedEntry,
} from "@/lib/sandboxes/secret-request-state";
import type {
  SecretGrantRequestCardOrigin,
  SecretRequestCanonicalDetail,
  SecretRequestOriginDisplay,
  SecretRequestTerminalView,
} from "@/lib/sandboxes/secret-request-view-model";
import type { GrantRequestCardStepFlags } from "@/components/notifications/grant-request-card-step-flags";
import {
  resolveSecretDetailAccess,
  useSecretGrantRequestsStore,
} from "@/stores/notifications/secret-grant-requests-store";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

/**
 * How this card answers, negotiated from the server's capabilities rather than
 * guessed from the actions one detail read happens to list: `resolve` for the
 * request-resolve route, `legacy` for the `decide` route, `loading` while the
 * answer is not known yet, `unknown` when no read settled it (the card then
 * shows the detail read's own failure and retry).
 */
export type GrantRequestResolveNegotiation =
  | "loading"
  | "resolve"
  | "legacy"
  | "unknown";

/**
 * A server without the capabilities route has no request detail route either,
 * so its detail read answers 404; a detail that lists resolve actions proves
 * the route exists. A failed read proves neither and settles nothing.
 */
function negotiationWithoutCapabilities(input: {
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly detailFailure: GrantRequestDetailFailure | null;
  readonly detailLoading: boolean;
}): GrantRequestResolveNegotiation {
  if (input.canonical !== null) {
    return input.canonical.supportsResolve ? "resolve" : "legacy";
  }
  if (input.detailFailure === "not-found") {
    return "legacy";
  }
  if (input.detailFailure === null && input.detailLoading) {
    return "loading";
  }
  return "unknown";
}

function grantRequestResolveNegotiation(input: {
  readonly capabilities: UseQueryResult<SecretRequestEnvironmentCapabilities>;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly detailFailure: GrantRequestDetailFailure | null;
  readonly detailLoading: boolean;
}): GrantRequestResolveNegotiation {
  const data = input.capabilities.data;
  if (data === undefined) {
    // A refetch of a read that already failed puts it back to pending; only
    // the first read may hold the card on loading, or every remount that
    // retries it would unmount the view that mounted it.
    const firstRead = input.capabilities.errorUpdateCount === 0;
    return input.capabilities.isLoading && firstRead ? "loading" : "unknown";
  }
  if (data.requestResolve === "supported") {
    return "resolve";
  }
  if (data.requestResolve === "rolled-back") {
    return "legacy";
  }
  return negotiationWithoutCapabilities(input);
}

export interface SecretGrantRequestTransientState {
  readonly duplicateServerName: string | null;
  readonly createFormKey: string;
  readonly setDuplicateServerName: (name: string | null) => void;
  readonly clearTransient: () => void;
  readonly remountCreateForm: () => void;
}

export interface UseGrantRequestCardDataResult {
  readonly userId: string | null;
  readonly transient: SecretGrantRequestTransientState;
  readonly shared: SecretRequestSharedEntry;
  readonly detailQuery: UseQueryResult<SecretRequestDetailQueryResult>;
  readonly capabilitiesQuery: UseQueryResult<SecretRequestEnvironmentCapabilities>;
  readonly negotiation: GrantRequestResolveNegotiation;
  readonly detailFailure: GrantRequestDetailFailure | null;
  readonly refusal: GrantRequestResolveRefusal | null;
  readonly setRefusal: (refusal: GrantRequestResolveRefusal | null) => void;
  readonly awaitingGitHubReturn: boolean;
  readonly markGitHubSetupOpened: () => void;
  readonly step: GrantRequestCardStep;
  readonly setStep: (step: GrantRequestCardStep) => void;
  readonly selectedSecretId: string | null;
  readonly setSelectedSecretId: (secretId: string) => void;
  readonly chooserError: string | null;
  readonly setChooserError: (message: string) => void;
  readonly githubError: string | null;
  readonly setGithubError: (message: string | null) => void;
  readonly clearChooserErrors: () => void;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly originDisplay: SecretRequestOriginDisplay;
  readonly destinationLabel: string | null;
  readonly reasonPreview: string | null;
  readonly sandboxLabel: string | null;
  readonly activeStep: GrantRequestCardStep;
  readonly isTerminal: boolean;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly permitted: readonly string[];
  readonly linkedAccessRevision: number | null;
  readonly terminalView: SecretRequestTerminalView | null;
}

export function useGrantRequestCardData(input: {
  readonly detail: GrantRequestDetail;
  readonly resolved: boolean;
  readonly environmentId: string;
  readonly origin: SecretGrantRequestCardOrigin | undefined;
}): UseGrantRequestCardDataResult {
  const { detail, resolved, environmentId } = input;
  const authStatus = useAuthStore((state) => state.status);
  const signedOutCause = useAuthStore((state) => state.signedOutCause);
  const userId = useAuthStore(signedInUserId);
  const accessById = useSecretGrantRequestsStore(
    (state) => state.environmentAccessById,
  );
  const transient = useSecretGrantRequestTransient(
    userId,
    detail.requestId,
    environmentId,
  );
  const shared = useSecretRequestSharedState(environmentId, detail.requestId);
  const capabilitiesQuery =
    useSecretRequestServerCapabilitiesQuery(environmentId);
  const detailQuery = useSecretRequestDetailQuery(
    environmentId,
    detail.requestId,
    detail.hostId ?? null,
  );
  const [step, setStep] = useState<GrantRequestCardStep>("summary");
  const [selectedSecretId, setSelectedSecretId] = useState<string | null>(null);
  const [chooserError, setChooserError] = useState<string | null>(null);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<GrantRequestResolveRefusal | null>(
    null,
  );
  const [awaitingGitHubReturn, setAwaitingGitHubReturn] = useState(false);

  const access = resolveSecretDetailAccess({
    detail,
    authStatus,
    signedOutCause,
    userId,
    environmentAccessById: accessById,
    enforceSignIn: false,
  });

  const canonical: SecretRequestCanonicalDetail | null = useMemo(() => {
    if (detailQuery.data?.kind !== "ok") return null;
    return mapGrantRequestDetailResponse(detailQuery.data.detail, detail);
  }, [detail, detailQuery.data]);

  const derived = grantRequestCardDerivedFields({
    detail,
    resolved,
    canonical,
    sharedTerminal: shared.terminal,
    detailQueryData: detailQuery.data,
    step,
    origin: input.origin,
    signedIn: access.signedIn,
    viewerAuthorized: access.canReadReason && access.canReadOrigin,
    policy: {
      networkPolicy: capabilitiesQuery.data?.secrets.networkPolicy ?? null,
      capabilitiesLoaded: capabilitiesQuery.data !== undefined,
    },
  });

  const clearChooserErrors = (): void => {
    setChooserError(null);
    setGithubError(null);
  };
  const detailFailure = grantRequestDetailFailure({
    data: detailQuery.data,
    isError: detailQuery.isError,
  });

  return {
    userId,
    transient,
    shared,
    detailQuery,
    capabilitiesQuery,
    negotiation: grantRequestResolveNegotiation({
      capabilities: capabilitiesQuery,
      canonical,
      detailFailure,
      detailLoading: detailQuery.isLoading,
    }),
    detailFailure,
    refusal,
    setRefusal,
    awaitingGitHubReturn,
    markGitHubSetupOpened: () => setAwaitingGitHubReturn(true),
    step,
    setStep,
    selectedSecretId,
    setSelectedSecretId,
    chooserError,
    setChooserError,
    githubError,
    setGithubError,
    clearChooserErrors,
    canonical: derived.canonical,
    originDisplay: derived.originDisplay,
    destinationLabel: derived.destinationLabel,
    reasonPreview: derived.reasonPreview,
    sandboxLabel: derived.sandboxLabel,
    activeStep: derived.activeStep,
    isTerminal: derived.isTerminal,
    stepFlags: derived.stepFlags,
    permitted: derived.permitted,
    linkedAccessRevision: derived.linkedAccessRevision,
    terminalView: derived.terminalView,
  };
}
