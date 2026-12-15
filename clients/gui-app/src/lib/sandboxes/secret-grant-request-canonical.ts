import type { SandboxGrantRequestDetailResponse } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import type {
  SecretRequestCanonicalDetail,
  SecretRequestCandidate,
  SecretRequestGitHubInspection,
  SecretRequestPermittedAction,
} from "@/lib/sandboxes/secret-request-view-model";

type GrantRequestFeedDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

function candidateEligible(eligibility: string): boolean {
  return (
    eligibility === "compatible_fixed" ||
    eligibility === "compatible_scoped" ||
    eligibility === "deferred"
  );
}

function mapGithub(
  github: SandboxGrantRequestDetailResponse["github"],
): SecretRequestGitHubInspection | null {
  if (github === null) return null;
  return {
    environmentKind: github.environmentKind,
    configured: github.configured,
    covered: github.covered,
    canAcknowledgeCoverage: github.canAcknowledgeCoverage,
    canOpenSetup: github.canOpenSetup,
    secretId: github.secretId,
    versionId: github.versionId,
    blocker: github.blocker,
    nextOwner: github.nextOwner,
    scopeDisclosure: github.scopeDisclosure,
    repositoryVerification: github.repositoryVerification,
    continuation:
      github.continuation === null
        ? null
        : {
            url: github.continuation.url,
            expiresAt: github.continuation.expiresAt,
            environmentKind: github.continuation.environmentKind,
            scopeDisclosure: github.continuation.scopeDisclosure,
          },
  };
}

function mapCandidates(
  rows: SandboxGrantRequestDetailResponse["candidates"],
): readonly SecretRequestCandidate[] {
  return rows.map((row) => ({
    secretId: row.secretId,
    name: row.name,
    versionId: row.versionId,
    accessMode: row.accessMode,
    accessRevision: row.accessRevision,
    eligible: candidateEligible(row.eligibility),
    destinations: [...row.hosts, ...row.patterns],
    sharedAcrossSandboxes: row.heldBy.length > 1 || row.hasBroaderDestinations,
  }));
}

function linkedScopeMismatch(
  linked: NonNullable<SandboxGrantRequestDetailResponse["linkedSecret"]>,
  destinationHost: string | null,
): string | null {
  if (linked.eligibleForNarrowGrant) return null;
  if (linked.alreadyGrantedToHost) return null;
  if (destinationHost === null) {
    return "This saved secret reaches more destinations than this request.";
  }
  return `This saved secret is wider than ${destinationHost}.`;
}

const RESOLVE_ACTIONS: ReadonlySet<SecretRequestPermittedAction> = new Set([
  "allow-linked",
  "link-existing",
  "bind-existing",
  "create-and-link",
  "acknowledge-coverage",
  "decline",
]);

export function mapGrantRequestDetailResponse(
  response: SandboxGrantRequestDetailResponse,
  feedDetail: GrantRequestFeedDetail,
): SecretRequestCanonicalDetail {
  const linked = response.linkedSecret;
  const permitted = response.permittedActions;
  const supportsResolve = permitted.some((action) =>
    RESOLVE_ACTIONS.has(action),
  );
  return {
    requestId: response.requestId,
    environmentId: response.environmentId,
    environmentKind: response.environmentKind,
    teamName: response.teamName,
    hostId: response.hostId,
    sandboxName: response.hostName,
    destination: response.destinationHost,
    port: response.port,
    protocol: response.protocol,
    secretId: linked?.secretId ?? null,
    versionId: linked?.versionId ?? null,
    secretName: linked?.name ?? null,
    requestedSecretName:
      response.requestedSecretName ?? feedDetail.secretName ?? null,
    linkedDestinations:
      linked === null ? [] : [...linked.hosts, ...linked.patterns],
    linkedScopeMismatch:
      linked === null
        ? null
        : linkedScopeMismatch(linked, response.destinationHost),
    alreadyCovered: githubCovered(response),
    agentTitle:
      response.origin.requesterDisplayName ?? feedDetail.agentTitle ?? null,
    taskTitle: feedDetail.taskTitle ?? null,
    reason: response.redacted ? null : response.reason,
    reasonRedacted: response.redacted || !response.canDecide,
    canDecide: response.canDecide,
    status: response.status,
    resolutionKind: response.resolutionKind,
    decidedBy: response.decidedBy,
    expiresAt: response.expiresAt,
    revision: response.revision,
    permittedActions: permitted,
    candidates: mapCandidates(response.candidates),
    github: mapGithub(response.github),
    supportsResolve,
    supportsCreateAndLink: permitted.includes("create-and-link"),
  };
}

function githubCovered(response: SandboxGrantRequestDetailResponse): boolean {
  return response.github?.covered === true;
}

export function feedDetailFromNotification(
  detail: GrantRequestFeedDetail,
): GrantRequestFeedDetail {
  return detail;
}
