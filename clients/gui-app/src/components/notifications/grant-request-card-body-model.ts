import type { SandboxGrantResolveConflictCode } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-secret-scoped-access";
import type { SecretRequestDetailQueryResult } from "@/hooks/sandboxes/use-secret-request-detail-query";
import type { SecretRequestResolveOutcome } from "@/hooks/sandboxes/use-secret-request-resolve-mutation";
import {
  buildTerminalPresentation,
  formatRequestDestinationLabel,
  resolveSecretRequestOriginDisplay,
  type SecretGrantRequestCardOrigin,
  type SecretRequestCanonicalDetail,
  type SecretRequestOriginDisplay,
  type SecretRequestTerminalView,
} from "@/lib/sandboxes/secret-request-view-model";
import type { GrantRequestCardStepFlags } from "@/components/notifications/grant-request-card-step-flags";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import { isTerminalSecretRequestDecision } from "@/lib/notifications/secrets-notification-detail";
import type { SecretRequestTerminalOutcome } from "@/lib/sandboxes/secret-request-state";
import { deriveGrantRequestCardStepFlags } from "@/components/notifications/grant-request-card-step-flags";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

export type GrantRequestTerminalStatus = GrantRequestDetail["decision"] | null;

export type GrantRequestActiveTerminalStatus = Exclude<
  GrantRequestTerminalStatus,
  null
>;

/** Why the canonical detail read produced no request to act on. */
export type GrantRequestDetailFailure =
  | "unauthorized"
  | "not-found"
  | "network-error";

/** A resolve the server refused outright: the request is gone, or not this account's to answer. */
export type GrantRequestResolveRefusal = "gone" | "unauthorized";

export function grantRequestTerminalStatus(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
}): GrantRequestTerminalStatus {
  const fromDetail = isTerminalSecretRequestDecision(input.detail.decision)
    ? input.detail.decision
    : null;
  if (fromDetail !== null) {
    return fromDetail;
  }
  if (input.sharedTerminal !== null) {
    return input.sharedTerminal.status;
  }
  if (
    input.canonical !== null &&
    isTerminalSecretRequestDecision(input.canonical.status)
  ) {
    return input.canonical.status;
  }
  return null;
}

export function grantRequestDestinationLabel(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
}): string | null {
  return formatRequestDestinationLabel({
    destination: input.canonical?.destination ?? input.detail.destination,
    port: input.canonical?.port ?? input.detail.port,
    protocol: input.canonical?.protocol ?? input.detail.protocol,
  });
}

export function grantRequestOriginDisplay(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly origin: SecretGrantRequestCardOrigin | undefined;
  readonly signedIn: boolean;
  readonly viewerAuthorized: boolean;
}): SecretRequestOriginDisplay {
  return resolveSecretRequestOriginDisplay({
    detail: input.detail,
    canonical: input.canonical,
    origin: input.origin,
    signedIn: input.signedIn,
    viewerAuthorized: input.viewerAuthorized,
  });
}

export function grantRequestDetailFailure(input: {
  readonly data: SecretRequestDetailQueryResult | undefined;
  readonly isError: boolean;
}): GrantRequestDetailFailure | null {
  if (input.data === undefined) {
    return input.isError ? "network-error" : null;
  }
  return input.data.kind === "ok" ? null : input.data.kind;
}

function grantRequestTerminalSecretName(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
}): string | null {
  return (
    input.sharedTerminal?.secretName ??
    input.detail.secretName ??
    input.canonical?.secretName ??
    null
  );
}

function grantRequestTerminalResolutionKind(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
}): string | null {
  const resolutionKind =
    input.sharedTerminal?.resolutionKind ??
    input.detail.resolutionKind ??
    input.canonical?.resolutionKind ??
    null;
  return resolutionKind ?? null;
}

function grantRequestTerminalDecidedBy(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
}): string | null {
  const decidedBy =
    input.sharedTerminal?.decidedBy ??
    input.detail.decidedBy ??
    input.canonical?.decidedBy ??
    null;
  return decidedBy ?? null;
}

/** The environment's current network policy, as the saved receipt describes it. */
export interface GrantRequestPolicySnapshot {
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly capabilitiesLoaded: boolean;
}

export function grantRequestTerminalView(input: {
  readonly terminalStatus: GrantRequestActiveTerminalStatus;
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly isGitHub: boolean;
  readonly environmentKind: "personal" | "team";
  readonly linkedPatterns: readonly string[] | null;
  readonly linkedAccessMode: string | null;
  readonly policy: GrantRequestPolicySnapshot;
  readonly openTaskAvailable: boolean;
}): SecretRequestTerminalView {
  const meta = {
    detail: input.detail,
    canonical: input.canonical,
    sharedTerminal: input.sharedTerminal,
  };
  return buildTerminalPresentation({
    status: input.terminalStatus,
    resolutionKind: grantRequestTerminalResolutionKind(meta),
    decidedBy: grantRequestTerminalDecidedBy(meta),
    isGitHub: input.isGitHub,
    sandboxName: input.sandboxLabel,
    secretName: grantRequestTerminalSecretName(meta),
    destinationLabel: input.destinationLabel,
    environmentKind: input.environmentKind,
    teamName: input.detail.teamName ?? input.canonical?.teamName ?? null,
    linkedPatterns: input.linkedPatterns,
    linkedAccessMode: input.linkedAccessMode,
    networkPolicy: input.policy.networkPolicy,
    capabilitiesLoaded: input.policy.capabilitiesLoaded,
    openTaskAvailable: input.openTaskAvailable,
  });
}

export function grantRequestStepFlags(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly resolved: boolean;
  readonly terminalStatus: GrantRequestTerminalStatus;
}): GrantRequestCardStepFlags {
  const isTerminal = input.resolved || input.terminalStatus !== null;
  return deriveGrantRequestCardStepFlags({
    detail: input.detail,
    canonical: input.canonical,
    isTerminal,
  });
}

/**
 * Conflicts that mean the card is answering from a stale read: the request
 * moved on, or the saved secret it offered changed underneath it.
 */
const STALE_GRANT_REQUEST_CONFLICT_CODES: ReadonlySet<string> =
  new Set<SandboxGrantResolveConflictCode>([
    "request_revision_stale",
    "request_already_decided",
    "request_expired",
    "secret_version_stale",
    "secret_access_stale",
  ]);

export function isStaleGrantRequestConflict(
  outcome: Extract<SecretRequestResolveOutcome, { kind: "conflict" }>,
): boolean {
  return STALE_GRANT_REQUEST_CONFLICT_CODES.has(outcome.code);
}

export type GrantRequestCardStep =
  | "summary"
  | "choose"
  | "create"
  | "github-inspect"
  | "linked-review";

export interface GrantRequestCardDerivedFields {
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

function grantRequestLinkedSecretMeta(input: {
  readonly detailQueryData: SecretRequestDetailQueryResult | undefined;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
}): {
  readonly linkedAccessRevision: number | null;
  readonly linkedPatterns: readonly string[] | null;
  readonly linkedAccessMode: string | null;
} {
  const linkedSecret =
    input.detailQueryData?.kind === "ok"
      ? input.detailQueryData.detail.linkedSecret
      : null;
  return {
    linkedAccessRevision: linkedSecret?.accessRevision ?? null,
    linkedPatterns:
      linkedSecret?.patterns ?? input.sharedTerminal?.linkedPatterns ?? null,
    linkedAccessMode:
      linkedSecret?.accessMode ??
      input.sharedTerminal?.linkedAccessMode ??
      null,
  };
}

function grantRequestCardTerminalViewOrNull(input: {
  readonly terminalStatus: GrantRequestTerminalStatus;
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly linkedPatterns: readonly string[] | null;
  readonly linkedAccessMode: string | null;
  readonly policy: GrantRequestPolicySnapshot;
  readonly openTaskAvailable: boolean;
}): SecretRequestTerminalView | null {
  if (input.terminalStatus === null) {
    return null;
  }
  const { environmentKind, isGitHub } = input.stepFlags;
  return grantRequestTerminalView({
    terminalStatus: input.terminalStatus,
    detail: input.detail,
    canonical: input.canonical,
    sharedTerminal: input.sharedTerminal,
    destinationLabel: input.destinationLabel,
    sandboxLabel: input.sandboxLabel,
    isGitHub,
    environmentKind,
    linkedPatterns: input.linkedPatterns,
    linkedAccessMode: input.linkedAccessMode,
    policy: input.policy,
    openTaskAvailable: input.openTaskAvailable,
  });
}

/** A row the host marked resolved without naming how still reads as closed. */
const RESOLVED_WITHOUT_STATUS = "closed";

export function grantRequestCardDerivedFields(input: {
  readonly detail: GrantRequestDetail;
  readonly resolved: boolean;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly sharedTerminal: SecretRequestTerminalOutcome | null;
  readonly detailQueryData: SecretRequestDetailQueryResult | undefined;
  readonly step: GrantRequestCardStep;
  readonly origin: SecretGrantRequestCardOrigin | undefined;
  readonly signedIn: boolean;
  readonly viewerAuthorized: boolean;
  readonly policy: GrantRequestPolicySnapshot;
}): GrantRequestCardDerivedFields {
  const { linkedAccessRevision, linkedPatterns, linkedAccessMode } =
    grantRequestLinkedSecretMeta({
      detailQueryData: input.detailQueryData,
      sharedTerminal: input.sharedTerminal,
    });
  const originDisplay = grantRequestOriginDisplay({
    detail: input.detail,
    canonical: input.canonical,
    origin: input.origin,
    signedIn: input.signedIn,
    viewerAuthorized: input.viewerAuthorized,
  });
  const destinationLabel = grantRequestDestinationLabel({
    detail: input.detail,
    canonical: input.canonical,
  });
  const sandboxLabel = input.canonical?.sandboxName ?? input.detail.sandboxName;
  const terminalStatus = grantRequestTerminalStatus({
    detail: input.detail,
    canonical: input.canonical,
    sharedTerminal: input.sharedTerminal,
  });
  const isTerminal = input.resolved || terminalStatus !== null;
  const activeStep = isTerminal ? "summary" : input.step;
  const stepFlags = grantRequestStepFlags({
    detail: input.detail,
    canonical: input.canonical,
    resolved: input.resolved,
    terminalStatus,
  });
  const permitted = input.canonical?.permittedActions ?? [];
  const openTaskAvailable = (input.origin?.onOpenTask ?? null) !== null;
  const terminalView = grantRequestCardTerminalViewOrNull({
    terminalStatus:
      terminalStatus ?? (input.resolved ? RESOLVED_WITHOUT_STATUS : null),
    detail: input.detail,
    canonical: input.canonical,
    sharedTerminal: input.sharedTerminal,
    destinationLabel,
    sandboxLabel,
    stepFlags,
    linkedPatterns,
    linkedAccessMode,
    policy: input.policy,
    openTaskAvailable,
  });

  return {
    canonical: input.canonical,
    originDisplay,
    destinationLabel,
    reasonPreview: originDisplay.reason,
    sandboxLabel,
    activeStep,
    isTerminal,
    stepFlags,
    permitted,
    linkedAccessRevision,
    terminalView,
  };
}
