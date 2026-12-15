import { SANDBOX_SECRET_NAME_PATTERN } from "@traycer/protocol/host/secret-intake-catalogue";
import { describeSavedSecretDomainReach } from "@/lib/sandboxes/secret-request-environment-reach";
import { environmentDisplayLabel } from "@/lib/sandboxes/secret-request-grant-copy";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-secret-scoped-access";

/**
 * Pure presentation and domain logic for `SecretGrantRequestCard` and its
 * specialized review subviews (GitHub coverage check, saved-secret chooser,
 * transient in-context creation, named-secret scope review, status-first
 * recovery, and durable terminal outcomes).
 *
 * Every agent-supplied string (`reason`, `secretName`, `destination`,
 * `sandboxName`) is treated as untrusted plain text. Reasons never establish
 * requester identity or narrow a credential's real scope.
 */

export type SecretRequestPermittedAction =
  | "allow-linked"
  | "link-existing"
  | "bind-existing"
  | "create-and-link"
  | "acknowledge-coverage"
  | "review-managed"
  | "choose"
  | "decline";

export type SecretRequestResolveAction =
  | "allow-linked"
  | "link-existing"
  | "bind-existing"
  | "create-and-link"
  | "acknowledge-coverage"
  | "decline";

export interface SecretRequestCandidate {
  readonly secretId: string;
  readonly name: string;
  readonly versionId: string;
  readonly accessMode: "fixed" | "deferred" | "scoped" | "environment";
  readonly accessRevision: number;
  readonly eligible: boolean;
  readonly destinations: readonly string[];
  readonly sharedAcrossSandboxes: boolean;
}

export type SecretRequestGitHubBlocker =
  | "app_unconfigured"
  | "name_conflict"
  | "not_linked"
  | "needs_installing_admin"
  | "no_installation"
  | "no_repository_selection"
  | "sandbox_not_granted"
  | "repository_unreachable"
  | "non_admin"
  | "broker_unavailable";

export type SecretRequestGitHubNextOwner =
  | "none"
  | "self"
  | "team_admin"
  | "deployment_operator";

export type SecretRequestGitHubRepoVerification =
  | {
      readonly status: "unknown";
      readonly repository: string | null;
      readonly permission: null;
    }
  | {
      readonly status: "verified";
      readonly repository: string;
      readonly permission: "read" | "write";
    }
  | {
      readonly status: "unreachable";
      readonly repository: string;
      readonly permission: null;
    };

export interface SecretRequestGitHubContinuation {
  readonly url: string;
  readonly expiresAt: number;
  readonly environmentKind: "personal" | "team";
  readonly scopeDisclosure: string;
}

export interface SecretRequestGitHubInspection {
  readonly environmentKind: "personal" | "team";
  readonly configured: boolean;
  readonly covered: boolean;
  readonly canAcknowledgeCoverage: boolean;
  readonly canOpenSetup: boolean;
  readonly secretId: string | null;
  readonly versionId: string | null;
  readonly blocker: SecretRequestGitHubBlocker | null;
  readonly nextOwner: SecretRequestGitHubNextOwner;
  readonly scopeDisclosure: string;
  readonly repositoryVerification: SecretRequestGitHubRepoVerification;
  readonly continuation: SecretRequestGitHubContinuation | null;
}

export interface SecretRequestCanonicalDetail {
  readonly requestId: string;
  readonly environmentId: string;
  readonly environmentKind: "personal" | "team";
  readonly teamName: string | null;
  readonly hostId: string | null;
  readonly sandboxName: string | null;
  readonly destination: string | null;
  readonly port: number | null;
  readonly protocol: string | null;
  readonly secretId: string | null;
  readonly versionId: string | null;
  readonly secretName: string | null;
  readonly requestedSecretName: string | null;
  readonly linkedDestinations: readonly string[];
  readonly linkedScopeMismatch: string | null;
  readonly alreadyCovered: boolean;
  readonly agentTitle: string | null;
  readonly taskTitle: string | null;
  readonly reason: string | null;
  readonly reasonRedacted: boolean;
  readonly canDecide: boolean;
  readonly status: string;
  readonly resolutionKind: string | null;
  readonly decidedBy: string | null;
  readonly expiresAt: number | null;
  readonly revision: string | null;
  readonly permittedActions: readonly SecretRequestPermittedAction[];
  readonly candidates: readonly SecretRequestCandidate[];
  readonly github: SecretRequestGitHubInspection | null;
  readonly supportsResolve: boolean;
  readonly supportsCreateAndLink: boolean;
}

export interface SecretGrantRequestCardOrigin {
  readonly hostId?: string | null | undefined;
  readonly agentTitle?: string | null | undefined;
  readonly taskTitle?: string | null | undefined;
  readonly taskSummary?: string | null | undefined;
  readonly onOpenChat?: (() => void) | null | undefined;
  readonly onOpenTask?: (() => void) | null | undefined;
}

export interface SecretGrantRequestCardDetail {
  readonly kind?: "grant-request" | undefined;
  readonly requestId: string;
  readonly secretName: string | null;
  readonly destination: string | null;
  readonly port?: number | null | undefined;
  readonly protocol?: string | null | undefined;
  readonly reason: string;
  readonly sandboxName: string | null;
  readonly hostId?: string | null | undefined;
  readonly agentId?: string | null | undefined;
  readonly epicId?: string | null | undefined;
  readonly chatId?: string | null | undefined;
  readonly agentTitle?: string | null | undefined;
  readonly taskTitle?: string | null | undefined;
  readonly canDecide?: boolean | undefined;
  readonly reasonRedacted?: boolean | undefined;
  readonly resolutionKind?: string | null | undefined;
  readonly environmentId: string | null;
  readonly teamName: string | null;
  readonly decision: string | null;
  readonly decidedBy: string | null;
}

const REASON_MAX_CHARS = 400;

const GITHUB_MANAGED_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "api.github.com",
  "uploads.github.com",
]);

export function normalizeHostname(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim().toLowerCase().replace(/\.$/, "");
  return trimmed.length === 0 ? null : trimmed;
}

function canonicalIndicatesGitHub(
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  if (canonical === null) return false;
  return (
    canonical.github !== null ||
    canonical.permittedActions.includes("review-managed")
  );
}

export function isManagedGitHubRequest(
  detail: SecretGrantRequestCardDetail,
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  if (canonicalIndicatesGitHub(canonical)) return true;
  const rawHost =
    canonical !== null ? canonical.destination : detail.destination;
  const host = normalizeHostname(rawHost);
  if (host === null || !GITHUB_MANAGED_HOSTS.has(host)) return false;
  const secret = canonical !== null ? canonical.secretName : detail.secretName;
  return secret === null || secret === "GH_TOKEN";
}

export function sanitizeBoundedPlainText(
  raw: string | null | undefined,
  maxLength: number,
): string | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw.replace(/[\p{Cc}\u2028\u2029]/gu, " ").trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > maxLength
    ? `${cleaned.slice(0, maxLength)}…`
    : cleaned;
}

function isDefaultHttpsEndpoint(
  protocol: string | null,
  port: number | null,
): boolean {
  const httpsOrImplicit = protocol === "https" || protocol === null;
  const port443OrImplicit = port === 443 || port === null;
  return httpsOrImplicit && port443OrImplicit;
}

export function formatRequestDestinationLabel(input: {
  readonly destination: string | null;
  readonly port: number | null;
  readonly protocol: string | null;
}): string | null {
  const host = sanitizeBoundedPlainText(input.destination, 253);
  if (host === null) return null;
  if (isDefaultHttpsEndpoint(input.protocol, input.port)) return host;
  const withPort = input.port === null ? host : `${host}:${input.port}`;
  return input.protocol === null || input.protocol === "https"
    ? withPort
    : `${withPort} (${input.protocol})`;
}

export interface SecretRequestOriginDisplay {
  readonly agentLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly taskTitle: string | null;
  readonly taskSummary: string | null;
  readonly reason: string | null;
  readonly canExpandContext: boolean;
}

function isReasonRedactedForViewer(
  detail: SecretGrantRequestCardDetail,
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  if (canonical !== null) {
    return canonical.reasonRedacted || !canonical.canDecide;
  }
  return detail.reasonRedacted === true || detail.canDecide === false;
}

function pickFirstText(
  candidates: readonly (string | null | undefined)[],
  maxLength: number,
): string | null {
  for (const candidate of candidates) {
    const cleaned = sanitizeBoundedPlainText(candidate, maxLength);
    if (cleaned !== null) return cleaned;
  }
  return null;
}

/**
 * Resolves origin metadata strictly from authenticated request and authorized
 * viewer context. Never invents an agent name when missing and never exposes
 * privileged task/reason text when signed out, unauthorized, or redacted.
 */
export function resolveSecretRequestOriginDisplay(input: {
  readonly detail: SecretGrantRequestCardDetail;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly origin: SecretGrantRequestCardOrigin | undefined;
  readonly signedIn: boolean;
  readonly viewerAuthorized: boolean;
}): SecretRequestOriginDisplay {
  const sandboxLabel = pickFirstText(
    [input.canonical?.sandboxName, input.detail.sandboxName],
    128,
  );
  if (!input.signedIn || !input.viewerAuthorized) {
    return {
      agentLabel: null,
      sandboxLabel,
      taskTitle: null,
      taskSummary: null,
      reason: null,
      canExpandContext: false,
    };
  }
  const agentLabel = pickFirstText(
    [
      input.canonical?.agentTitle,
      input.origin?.agentTitle,
      input.detail.agentTitle,
    ],
    120,
  );
  if (isReasonRedactedForViewer(input.detail, input.canonical)) {
    return {
      agentLabel,
      sandboxLabel,
      taskTitle: null,
      taskSummary: null,
      reason: null,
      canExpandContext: false,
    };
  }
  const taskTitle = pickFirstText(
    [
      input.canonical?.taskTitle,
      input.origin?.taskTitle,
      input.detail.taskTitle,
    ],
    160,
  );
  const taskSummary = sanitizeBoundedPlainText(input.origin?.taskSummary, 240);
  const rawReason =
    input.canonical !== null ? input.canonical.reason : input.detail.reason;
  const reason = sanitizeBoundedPlainText(rawReason, REASON_MAX_CHARS);
  return {
    agentLabel,
    sandboxLabel,
    taskTitle,
    taskSummary,
    reason,
    canExpandContext: reason !== null || taskSummary !== null,
  };
}

export interface CandidateBuckets {
  readonly configured: readonly SecretRequestCandidate[];
  readonly deferred: readonly SecretRequestCandidate[];
}

export function bucketEligibleCandidates(
  candidates: readonly SecretRequestCandidate[],
): CandidateBuckets {
  const configured: SecretRequestCandidate[] = [];
  const deferred: SecretRequestCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate.eligible) continue;
    if (candidate.accessMode === "deferred") {
      deferred.push(candidate);
    } else {
      configured.push(candidate);
    }
  }
  return { configured, deferred };
}

export type TransientSecretValidationResult =
  | { readonly kind: "ok"; readonly normalizedName: string }
  | {
      readonly kind: "duplicate";
      readonly message: string;
      readonly existingCandidate: SecretRequestCandidate | null;
    }
  | {
      readonly kind: "error";
      readonly field: "name" | "value";
      readonly message: string;
    };

export function validateTransientSecretEntry(input: {
  readonly rawName: string;
  readonly hasValue: boolean;
  readonly candidates: readonly SecretRequestCandidate[];
}): TransientSecretValidationResult {
  const trimmedName = input.rawName.trim();
  if (!SANDBOX_SECRET_NAME_PATTERN.test(trimmedName)) {
    return {
      kind: "error",
      field: "name",
      message:
        "Use capital letters, numbers and underscores. Start with a letter.",
    };
  }
  const existing =
    input.candidates.find((candidate) => candidate.name === trimmedName) ??
    null;
  if (existing !== null) {
    return {
      kind: "duplicate",
      message:
        "This name is already in use. Choose the saved secret or use a different name.",
      existingCandidate: existing.eligible ? existing : null,
    };
  }
  if (!input.hasValue) {
    return {
      kind: "error",
      field: "value",
      message: "Enter a value.",
    };
  }
  return { kind: "ok", normalizedName: trimmedName };
}

export interface GitHubBlockerCopy {
  readonly heading: string;
  readonly detail: string;
  readonly nextStep: string;
}

const STATIC_GITHUB_BLOCKERS: Readonly<
  Partial<Record<SecretRequestGitHubBlocker, GitHubBlockerCopy>>
> = {
  app_unconfigured: {
    heading: "GitHub App unavailable",
    detail: "Managed GitHub access isn’t configured on this deployment.",
    nextStep:
      "Ask a deployment operator to configure the Traycer GitHub App, or decline this request.",
  },
  name_conflict: {
    heading: "GH_TOKEN name conflict",
    detail:
      "Another secret in this environment already uses the name GH_TOKEN, so managed GitHub access cannot be issued.",
    nextStep:
      "Rename or remove the conflicting GH_TOKEN secret in Secrets, then check again.",
  },
  not_linked: {
    heading: "GitHub isn’t connected yet",
    detail:
      "No active GitHub link is configured for this environment and sandbox.",
    nextStep:
      "Connect GitHub in setup, then return here and check the connection again.",
  },
  no_installation: {
    heading: "GitHub App not installed",
    detail:
      "GitHub is linked, but the Traycer GitHub App isn’t installed on an account yet.",
    nextStep:
      "Install the GitHub App in setup, then return here and check again.",
  },
  broker_unavailable: {
    heading: "Couldn’t verify GitHub connection",
    detail: "Traycer couldn’t reach GitHub status right now.",
    nextStep: "Try checking the connection again in a moment.",
  },
};

function dynamicGitHubBlocker(
  github: SecretRequestGitHubInspection,
  teamLabel: string,
): GitHubBlockerCopy {
  switch (github.blocker) {
    case "needs_installing_admin":
      return {
        heading: "Team GitHub installer needed",
        detail: `The installing admin’s GitHub link for ${teamLabel} is no longer active.`,
        nextStep: github.canOpenSetup
          ? `Open GitHub setup to restore the installing admin for ${teamLabel}, then check again.`
          : `Ask a ${teamLabel} admin to restore the installing admin in GitHub settings.`,
      };
    case "non_admin":
      return {
        heading: "Team admin required",
        detail: `Managed GitHub access for ${teamLabel} isn’t ready for this sandbox.`,
        nextStep: `Ask a ${teamLabel} admin to update the team’s GitHub connection.`,
      };
    case "no_repository_selection":
      return {
        heading: "No repositories selected",
        detail:
          github.environmentKind === "team"
            ? `No repositories are enabled in ${teamLabel}’s shared GitHub set yet.`
            : "The GitHub App installation does not include any repositories yet.",
        nextStep:
          "Select the repositories to share in GitHub setup, then check again.",
      };
    case "repository_unreachable": {
      const repo = github.repositoryVerification.repository;
      return {
        heading: "Repository not in current GitHub access",
        detail:
          repo === null
            ? "The current GitHub connection cannot reach the requested repository."
            : `The current GitHub connection cannot reach ${repo}.`,
        nextStep: github.canOpenSetup
          ? "Update repository access in GitHub setup, then check again."
          : `Ask a ${teamLabel} admin to update repository access, or decline this request.`,
      };
    }
    case "sandbox_not_granted":
      return {
        heading: "GitHub API access isn’t active on this sandbox",
        detail:
          "Git push over the repository proxy does not grant GitHub API access on api.github.com.",
        nextStep: github.canOpenSetup
          ? "Review GitHub setup for this environment, then check again."
          : "Decline this request or ask an environment admin to review GitHub setup.",
      };
    default:
      return {
        heading: "GitHub connection needed",
        detail:
          "This sandbox does not have a live managed GitHub API connection yet.",
        nextStep: github.canOpenSetup
          ? "Open GitHub setup, then return here and check again."
          : "Ask an environment admin to configure GitHub access.",
      };
  }
}

export function describeGitHubBlocker(
  github: SecretRequestGitHubInspection,
  teamName: string | null,
): GitHubBlockerCopy {
  if (github.blocker !== null) {
    const known = STATIC_GITHUB_BLOCKERS[github.blocker];
    if (known !== undefined) return known;
  }
  return dynamicGitHubBlocker(github, teamName ?? "this team");
}

function approvedBodyLine(input: {
  readonly status: string;
  readonly sandbox: string;
  readonly secretName: string | null;
  readonly destinationLabel: string | null;
}): string {
  if (input.status === "approved_default") {
    return input.secretName !== null
      ? `${input.sandbox} and future sandboxes in this environment can use ${input.secretName}.`
      : `Approved for ${input.sandbox} and future sandboxes in this environment.`;
  }
  if (input.secretName !== null && input.destinationLabel !== null) {
    return `${input.sandbox} can use ${input.secretName} with ${input.destinationLabel}.`;
  }
  if (input.secretName !== null) {
    return `${input.sandbox} can use ${input.secretName}.`;
  }
  if (input.destinationLabel !== null) {
    return `${input.sandbox} can reach ${input.destinationLabel}.`;
  }
  return `Access was granted to ${input.sandbox}.`;
}

function isAlreadyCoveredResolution(resolutionKind: string | null): boolean {
  return (
    resolutionKind === "already_covered" ||
    resolutionKind === "already-covered" ||
    resolutionKind === "acknowledge-coverage"
  );
}

function isCreatedAndLinkedResolution(resolutionKind: string | null): boolean {
  return (
    resolutionKind === "created-and-linked" ||
    resolutionKind === "create-and-link"
  );
}

function isEnvironmentWideSecretSaved(input: {
  readonly resolutionKind: string | null;
  readonly linkedAccessMode: string | null;
}): boolean {
  if (isCreatedAndLinkedResolution(input.resolutionKind)) {
    return true;
  }
  if (input.linkedAccessMode !== "environment") {
    return false;
  }
  return (
    input.resolutionKind === "granted" ||
    input.resolutionKind === "default_granted"
  );
}

function isApprovedStatus(status: string): boolean {
  return status === "approved" || status === "approved_default";
}

export interface SecretRequestTerminalView {
  readonly tone: "done" | "muted" | "warning";
  readonly heading: string;
  readonly body: string;
  readonly domainReachLine: string | null;
  readonly showOpenTask: boolean;
  readonly decidedByLine: string | null;
}

export interface SecretRequestTerminalInput {
  readonly status: string;
  readonly resolutionKind: string | null;
  readonly decidedBy: string | null;
  readonly isGitHub: boolean;
  readonly sandboxName: string | null;
  readonly secretName: string | null;
  readonly destinationLabel: string | null;
  readonly environmentKind: "personal" | "team";
  readonly teamName: string | null;
  readonly linkedPatterns: readonly string[] | null;
  readonly linkedAccessMode: string | null;
  /** The environment's current policy; `null` when unavailable or not loaded. */
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly capabilitiesLoaded: boolean;
  readonly openTaskAvailable: boolean;
}

const EXPIRED_TERMINAL: SecretRequestTerminalView = {
  tone: "muted",
  heading: "Request expired",
  body: "This request expired before it was answered. No permissions changed.",
  domainReachLine: null,
  showOpenTask: false,
  decidedByLine: null,
};

const CLOSED_TERMINAL: SecretRequestTerminalView = {
  tone: "muted",
  heading: "Request closed",
  body: "This request is no longer open.",
  domainReachLine: null,
  showOpenTask: false,
  decidedByLine: null,
};

function alreadyCoveredTerminal(
  isGitHub: boolean,
  decidedBy: string | null,
): SecretRequestTerminalView {
  return {
    tone: "done",
    heading: "Request closed",
    body: isGitHub
      ? "The saved GitHub connection is still in place. No permissions changed."
      : "Existing access already covers this request. No permissions changed.",
    domainReachLine: null,
    showOpenTask: false,
    decidedByLine: decidedBy === null ? null : `Closed by ${decidedBy}.`,
  };
}

/**
 * The receipt of an environment-wide save says the key is saved, not that a
 * sandbox already holds it: nothing on the request reports installation.
 */
function savedSecretTerminal(
  input: SecretRequestTerminalInput,
): SecretRequestTerminalView {
  const environmentLabel = environmentDisplayLabel({
    environmentKind: input.environmentKind,
    teamName: input.teamName,
  });
  const subject = input.secretName ?? "This key";
  return {
    tone: "done",
    heading: "Secret saved",
    body: `${subject} is saved in ${environmentLabel}.`,
    domainReachLine:
      input.linkedPatterns === null
        ? null
        : describeSavedSecretDomainReach({
            patterns: input.linkedPatterns,
            environmentLabel,
            networkPolicy: input.networkPolicy,
            capabilitiesLoaded: input.capabilitiesLoaded,
          }),
    showOpenTask: input.openTaskAvailable,
    decidedByLine: null,
  };
}

function approvedTerminal(
  input: SecretRequestTerminalInput,
  decidedBy: string | null,
): SecretRequestTerminalView {
  if (isEnvironmentWideSecretSaved(input)) {
    return savedSecretTerminal(input);
  }
  return {
    tone: "done",
    heading: "Access granted",
    body: approvedBodyLine({
      status: input.status,
      sandbox: input.sandboxName ?? "This sandbox",
      secretName: input.secretName,
      destinationLabel: input.destinationLabel,
    }),
    domainReachLine: null,
    showOpenTask: input.openTaskAvailable,
    decidedByLine: decidedBy === null ? null : `Approved by ${decidedBy}.`,
  };
}

function declinedTerminal(
  input: SecretRequestTerminalInput,
  decidedBy: string | null,
): SecretRequestTerminalView {
  const target =
    input.secretName ??
    input.destinationLabel ??
    (input.isGitHub ? "GitHub" : "this service");
  return {
    tone: "muted",
    heading: "Request declined",
    body: input.isGitHub
      ? "No permissions changed. The agent keeps its existing GitHub access."
      : `No new access to ${target} was granted.`,
    domainReachLine: null,
    showOpenTask: false,
    decidedByLine: decidedBy === null ? null : `Declined by ${decidedBy}.`,
  };
}

export function buildTerminalPresentation(
  input: SecretRequestTerminalInput,
): SecretRequestTerminalView {
  const decidedBy = sanitizeBoundedPlainText(input.decidedBy, 120);
  if (isAlreadyCoveredResolution(input.resolutionKind)) {
    return alreadyCoveredTerminal(input.isGitHub, decidedBy);
  }
  if (isApprovedStatus(input.status)) {
    return approvedTerminal(input, decidedBy);
  }
  if (input.status === "declined") {
    return declinedTerminal(input, decidedBy);
  }
  if (input.status === "expired") {
    return EXPIRED_TERMINAL;
  }
  return CLOSED_TERMINAL;
}
