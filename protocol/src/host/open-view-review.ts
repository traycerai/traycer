import { gitStageSchema, type GitSubscribeStatusEventV13 } from "./git-schemas";
import type { OpenViewCut, OpenViewResource } from "./open-view";
import type { PrSubscribeDetailServerFrame } from "./pr-schemas";

const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export function isReviewOid(value: string | null): value is string {
  return value !== null && oidPattern.test(value);
}

export function gitOpeningTarget(resource: OpenViewResource) {
  if (resource.kind !== "diff" || resource.revision !== "current") return null;
  if (resource.target?.startsWith("git-file:")) {
    const stage = gitStageSchema.safeParse(
      resource.target.slice("git-file:".length),
    );
    if (
      !stage.success ||
      resource.path
        .split("/")
        .some((part) => !part || part === "." || part === "..") ||
      /[\\\r\n\0]/u.test(resource.path)
    )
      return null;
    return {
      runningDir: resource.workspaceId,
      filePath: resource.path,
      stage: stage.data,
    };
  }
  if (
    resource.path !== "." ||
    !["git-bundle:merge", "git-bundle:staged", "git-bundle:changes"].some(
      (target) => resource.target === target,
    )
  )
    return null;
  return { runningDir: resource.workspaceId, filePath: null, stage: null };
}

export function prOpeningTarget(resource: OpenViewResource) {
  if (
    resource.kind !== "pr" ||
    resource.revision !== "current" ||
    (resource.target !== "detail" && resource.target !== "diff") ||
    resource.workspaceId !== "github.com"
  )
    return null;
  const match = /^([a-z0-9_.-]+)\/([a-z0-9_.-]+)\/([1-9]\d{0,9})$/iu.exec(
    resource.path,
  );
  if (!match || Number(match[3]) > 2147483647) return null;
  return {
    githubHost: resource.workspaceId,
    owner: match[1],
    repo: match[2],
    prNumber: Number(match[3]),
  };
}

export function gitOpeningCut(
  event: Exclude<GitSubscribeStatusEventV13, { type: "error" }>,
): OpenViewCut {
  return {
    revision: event.nestedFingerprint,
    anchor: "status",
    window: 0,
    empty: event.files.length === 0,
  };
}

export function prOpeningCut(
  frame: Exclude<PrSubscribeDetailServerFrame, { kind: "error" }>,
  baseOid: string,
): OpenViewCut {
  return {
    revision: JSON.stringify([
      baseOid,
      frame.core.headRefOid,
      frame.core.observedAt,
    ]),
    anchor: "detail",
    window: 0,
    empty: false,
  };
}
