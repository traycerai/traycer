import { isManagedGitHubRequest } from "@/lib/sandboxes/secret-request-view-model";
import type { SecretRequestCanonicalDetail } from "@/lib/sandboxes/secret-request-view-model";
import type { SecretRequestGitHubInspection } from "@/lib/sandboxes/secret-request-view-model";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

export interface GrantRequestCardStepFlags {
  readonly canChoose: boolean;
  readonly canLinked: boolean;
  readonly canGitHub: boolean;
  readonly showGitHubRepairSummary: boolean;
  readonly githubRepairInspection: SecretRequestGitHubInspection | null;
  /** Verified saved GitHub coverage the server offers to acknowledge. */
  readonly githubCoverageInspection: SecretRequestGitHubInspection | null;
  readonly canDecline: boolean;
  readonly canAddNamedMissing: boolean;
  readonly canChooseMissing: boolean;
  readonly requestedSecretName: string | null;
  readonly environmentKind: "personal" | "team";
  readonly isGitHub: boolean;
}

function grantRequestInteractionOpen(isTerminal: boolean): boolean {
  return !isTerminal;
}

function grantRequestPermittedActions(
  canonical: SecretRequestCanonicalDetail | null,
): readonly string[] {
  return canonical?.permittedActions ?? [];
}

function grantRequestCanChoose(
  interactionOpen: boolean,
  permitted: readonly string[],
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  if (!interactionOpen) {
    return false;
  }
  if (!permitted.includes("choose")) {
    return false;
  }
  return canonical?.supportsResolve === true;
}

function grantRequestCanLinked(
  interactionOpen: boolean,
  permitted: readonly string[],
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  if (!interactionOpen) {
    return false;
  }
  if (!permitted.includes("allow-linked")) {
    return false;
  }
  if (canonical === null) {
    return false;
  }
  return canonical.secretName !== null;
}

function grantRequestCanGitHub(
  interactionOpen: boolean,
  permitted: readonly string[],
  isGitHub: boolean,
): boolean {
  if (!interactionOpen) {
    return false;
  }
  if (!permitted.includes("review-managed")) {
    return false;
  }
  return isGitHub;
}

function grantRequestGitHubRepairInspection(
  canGitHub: boolean,
  github: SecretRequestGitHubInspection | null,
): SecretRequestGitHubInspection | null {
  if (!canGitHub || github === null) {
    return null;
  }
  if (github.covered || !github.canOpenSetup || github.continuation === null) {
    return null;
  }
  return github;
}

function isAcknowledgeableGitHubCoverage(
  github: SecretRequestGitHubInspection,
): boolean {
  return (
    github.covered &&
    github.canAcknowledgeCoverage &&
    github.secretId !== null &&
    github.versionId !== null
  );
}

function grantRequestGitHubCoverageInspection(input: {
  readonly interactionOpen: boolean;
  readonly permitted: readonly string[];
  readonly isGitHub: boolean;
  readonly github: SecretRequestGitHubInspection | null;
}): SecretRequestGitHubInspection | null {
  if (!input.interactionOpen || !input.isGitHub || input.github === null) {
    return null;
  }
  if (!input.permitted.includes("acknowledge-coverage")) {
    return null;
  }
  return isAcknowledgeableGitHubCoverage(input.github) ? input.github : null;
}

function grantRequestCanDecline(
  interactionOpen: boolean,
  permitted: readonly string[],
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  if (!interactionOpen) {
    return false;
  }
  if (permitted.includes("decline")) {
    return true;
  }
  return canonical?.supportsResolve === true;
}

function grantRequestEnvironmentKind(
  detail: GrantRequestDetail,
  canonical: SecretRequestCanonicalDetail | null,
): "personal" | "team" {
  return (
    canonical?.environmentKind ??
    (detail.teamName === null ? "personal" : "team")
  );
}

function grantRequestCanAddNamedMissing(input: {
  readonly interactionOpen: boolean;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly requestedSecretName: string | null;
  readonly canLinked: boolean;
  readonly canGitHub: boolean;
}): boolean {
  if (!input.interactionOpen) {
    return false;
  }
  if (input.canonical?.supportsCreateAndLink !== true) {
    return false;
  }
  if (input.requestedSecretName === null) {
    return false;
  }
  if (input.canLinked || input.canGitHub) {
    return false;
  }
  return true;
}

export function deriveGrantRequestCardStepFlags(input: {
  readonly detail: GrantRequestDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly isTerminal: boolean;
}): GrantRequestCardStepFlags {
  const { detail, canonical, isTerminal } = input;
  const interactionOpen = grantRequestInteractionOpen(isTerminal);
  const isGitHub = isManagedGitHubRequest(detail, canonical);
  const permitted = grantRequestPermittedActions(canonical);
  const canChoose = grantRequestCanChoose(
    interactionOpen,
    permitted,
    canonical,
  );
  const canLinked = grantRequestCanLinked(
    interactionOpen,
    permitted,
    canonical,
  );
  const canGitHub = grantRequestCanGitHub(interactionOpen, permitted, isGitHub);
  const githubInspection = canonical?.github ?? null;
  const githubRepairInspection = grantRequestGitHubRepairInspection(
    canGitHub,
    githubInspection,
  );
  const githubCoverageInspection = grantRequestGitHubCoverageInspection({
    interactionOpen,
    permitted,
    isGitHub,
    github: githubInspection,
  });
  const canDecline = grantRequestCanDecline(
    interactionOpen,
    permitted,
    canonical,
  );
  const requestedSecretName =
    canonical?.requestedSecretName ?? detail.secretName ?? null;
  const environmentKind = grantRequestEnvironmentKind(detail, canonical);
  const canAddNamedMissing = grantRequestCanAddNamedMissing({
    interactionOpen,
    canonical,
    requestedSecretName,
    canLinked,
    canGitHub,
  });
  const canChooseMissing = canChoose && requestedSecretName === null;

  return {
    canChoose,
    canLinked,
    canGitHub,
    showGitHubRepairSummary: githubRepairInspection !== null,
    githubRepairInspection,
    githubCoverageInspection,
    canDecline,
    canAddNamedMissing,
    canChooseMissing,
    requestedSecretName,
    environmentKind,
    isGitHub,
  };
}
