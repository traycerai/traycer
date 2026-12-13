import type {
  PrLightItem,
  PrSubscribeDetailServerFrame,
} from "@traycer/protocol/host/pr-schemas";

const base = { owner: "sample", repo: "storefront", prNumber: 42 };
const author = { login: "Sam", avatarUrl: null };
const file = {
  path: "src/checkout/Address.tsx",
  additions: 1,
  deletions: 1,
  changeType: "modified",
} as const;
export function samplePullRequest(title: string): PrLightItem {
  return {
    githubHost: "github.com",
    base,
    prUrl: null,
    state: "open",
    liveness: "live",
    observedAt: null,
    isDraft: false,
    title,
    baseRefName: "main",
    headRefName: "checkout",
    additions: 1,
    deletions: 1,
    checksRollup: { success: 1, failure: 0, pending: 0, total: 1 },
    reviewDecision: "review_required",
    commentCount: 1,
    updatedAt: null,
    repoIdentifier: base,
    repoRole: "superproject",
    linkGroupKey: null,
    owners: [],
  };
}
export function sampleDetail(
  title: string,
): Exclude<PrSubscribeDetailServerFrame, { kind: "error" }> {
  const observedAt = Date.now();
  return {
    kind: "snapshot",
    sourceStatus: "ok",
    notice: null,
    hasBinaryPayload: false,
    liveness: "live",
    core: {
      ...samplePullRequest(title),
      base,
      githubHost: "github.com",
      author,
      body: "Keep the apartment number visible on small screens.",
      reviewRequests: [],
      mergedAt: null,
      headRefOid: null,
    },
    checks: {
      observedAt,
      isTruncated: false,
      contexts: [
        {
          name: "Mobile layout",
          workflowName: "Tests",
          appLogoUrl: null,
          appName: null,
          event: null,
          description: null,
          status: "completed",
          conclusion: "success",
          detailsUrl: null,
        },
      ],
    },
    activity: {
      observedAt,
      isTruncated: false,
      items: [
        {
          id: "question",
          kind: "comment",
          author,
          body: "Can we try this with a saved address?",
          createdAt: observedAt,
        },
      ],
    },
    reviewThreads: { observedAt, isTruncated: false, threads: [] },
    files: { observedAt, isTruncated: false, totalCount: 1, files: [file] },
    commits: {
      observedAt,
      isTruncated: false,
      totalCount: 1,
      commits: [
        {
          oid: "fa824ae",
          messageHeadline: title,
          author,
          authorName: null,
          committedAt: observedAt,
        },
      ],
    },
  };
}
