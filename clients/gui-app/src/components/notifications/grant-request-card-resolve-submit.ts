import type { RefObject } from "react";
import type { SecretRequestResolveVariables } from "@/hooks/sandboxes/use-secret-request-resolve-mutation";
import type { SecretRequestCanonicalDetail } from "@/lib/sandboxes/secret-request-view-model";
import type { SecretRequestCandidate } from "@/lib/sandboxes/secret-request-view-model";
import type { CreateAndLinkDispatchSnapshot } from "@/hooks/sandboxes/use-secret-request-resolve-mutation";

export function grantRequestDeclineBody(
  canonical: SecretRequestCanonicalDetail,
  operationId: string,
): SecretRequestResolveVariables | null {
  if (canonical.revision === null) {
    return null;
  }
  const hostId = canonical.hostId;
  return {
    action: "decline",
    revision: canonical.revision,
    operationId,
    ...(hostId !== null ? { hostId } : {}),
  };
}

export function grantRequestAllowLinkedBody(input: {
  readonly canonical: SecretRequestCanonicalDetail;
  readonly accessRevision: number;
  readonly operationId: string;
}): SecretRequestResolveVariables | null {
  if (
    input.canonical.revision === null ||
    input.canonical.hostId === null ||
    input.canonical.secretId === null ||
    input.canonical.versionId === null
  ) {
    return null;
  }
  return {
    action: "allow-linked",
    revision: input.canonical.revision,
    operationId: input.operationId,
    hostId: input.canonical.hostId,
    secretId: input.canonical.secretId,
    versionId: input.canonical.versionId,
    accessRevision: input.accessRevision,
  };
}

export function grantRequestGitHubAcknowledgeBody(
  canonical: SecretRequestCanonicalDetail,
  operationId: string,
): SecretRequestResolveVariables | null {
  if (canonical.revision === null || canonical.hostId === null) {
    return null;
  }
  const github = canonical.github;
  if (
    github === null ||
    github.secretId === null ||
    github.versionId === null
  ) {
    return null;
  }
  return {
    action: "acknowledge-coverage",
    revision: canonical.revision,
    operationId,
    hostId: canonical.hostId,
    secretId: github.secretId,
    versionId: github.versionId,
  };
}

export function grantRequestCreateAndLinkBody(
  canonical: SecretRequestCanonicalDetail,
  operationId: string,
): SecretRequestResolveVariables | null {
  if (canonical.revision === null || canonical.hostId === null) {
    return null;
  }
  return {
    action: "create-and-link",
    revision: canonical.revision,
    operationId,
    hostId: canonical.hostId,
  };
}

export function grantRequestLinkCandidateBody(
  canonical: SecretRequestCanonicalDetail,
  candidate: SecretRequestCandidate,
  operationId: string,
): SecretRequestResolveVariables | null {
  if (canonical.revision === null || canonical.hostId === null) {
    return null;
  }
  const action =
    candidate.accessMode === "deferred" ? "bind-existing" : "link-existing";
  return {
    action,
    revision: canonical.revision,
    operationId,
    hostId: canonical.hostId,
    secretId: candidate.secretId,
    versionId: candidate.versionId,
    accessRevision: candidate.accessRevision,
  };
}

export function rememberCreateAndLinkSnapshot(
  ref: RefObject<CreateAndLinkDispatchSnapshot | null>,
  snapshot: CreateAndLinkDispatchSnapshot,
): void {
  ref.current = snapshot;
}
