import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import { sampleDetail, samplePullRequest } from "../sample-pr";
import type { PrRange } from "./local-diff";
import type { PrDetail, PrList } from "./streams";

const OPEN = 42;
const UNAVAILABLE = 40;

function pull(prNumber: number, over: Partial<PrLightItem>): PrLightItem {
  const item = samplePullRequest("");
  return {
    ...item,
    base: { owner: "sample", repo: "storefront", prNumber },
    prUrl: `https://example.com/sample/storefront/pull/${prNumber}`,
    headRefName: `branch-${prNumber}`,
    updatedAt: Date.now() - (50 - prNumber) * 3_600_000,
    ...over,
  };
}

const inStack = (position: number) => ({
  number: 7,
  baseRefName: "main",
  size: 2,
  position,
});

function pulls(title: string): readonly PrLightItem[] {
  return [
    pull(OPEN, {
      title,
      headRefName: "checkout",
      reviewDecision: "changes_requested",
      checksRollup: { success: 1, failure: 1, pending: 0, total: 2 },
      commentCount: 3,
    }),
    pull(43, {
      title: "Wallet: store saved cards",
      headRefName: "wallet-store",
      stack: inStack(1),
    }),
    pull(44, {
      title: "Wallet: pick a saved card",
      baseRefName: "wallet-store",
      headRefName: "wallet-picker",
      stack: inStack(2),
    }),
    pull(41, {
      title: "Show the total above the keyboard",
      state: "merged",
      reviewDecision: "approved",
    }),
    pull(UNAVAILABLE, { title: "Try a one-page checkout", state: "closed" }),
  ];
}

export function stressList(title: string): PrList {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    sourceStatus: "ok",
    notice: null,
    items: [...pulls(title)],
  };
}

export function stressDetail(title: string, prNumber: number): PrDetail {
  const item = pulls(title).find((one) => one.base?.prNumber === prNumber);
  const plain = sampleDetail(item?.title ?? title);
  const core = {
    ...plain.core,
    ...item,
    base: { owner: "sample", repo: "storefront", prNumber },
    githubHost: plain.core.githubHost,
    mergedAt: item?.state === "merged" ? Date.now() - 86_400_000 : null,
  };
  const detail: PrDetail = {
    ...plain,
    core,
    sourceStatus: prNumber === UNAVAILABLE ? "gh-unavailable" : "ok",
  };
  if (prNumber !== OPEN) return detail;
  const author = { login: "Robin", avatarUrl: null };
  const at = Date.now() - 3_600_000;
  return {
    ...detail,
    checks: {
      ...plain.checks,
      contexts: [
        ...plain.checks.contexts,
        {
          name: "Payment flow",
          workflowName: "Tests",
          appLogoUrl: null,
          appName: null,
          event: "pull_request",
          description: null,
          status: "completed",
          conclusion: "failure",
          detailsUrl: "https://example.com/checks/payment-flow",
        },
      ],
    },
    activity: {
      ...plain.activity,
      items: [
        ...plain.activity.items,
        {
          id: "review-1",
          kind: "review",
          author,
          body: "One thing before this goes in.",
          state: "changes_requested",
          createdAt: at,
        },
      ],
    },
    reviewThreads: {
      ...plain.reviewThreads,
      threads: [
        {
          id: "thread-1",
          reviewId: "review-1",
          path: "src/checkout/Address.tsx",
          line: 2,
          originalLine: 2,
          side: "right",
          subject: "line",
          isResolved: false,
          isOutdated: false,
          diffHunk:
            "@@ -1,3 +1,3 @@\n export function Address({ street, unit }) {\n-  return <Text>{street}</Text>;\n+  return <Text>{street} {unit}</Text>;",
          comments: [
            {
              id: "comment-1",
              author,
              body: "An empty unit leaves a trailing space. Can we trim it?",
              createdAt: at,
              url: null,
            },
          ],
          totalCommentCount: 1,
        },
      ],
    },
  };
}

export const stressRange: PrRange = {
  kind: "range",
  key: "sample-cases",
  runningDir: null,
  baseRef: "main",
  mergeBaseOid: "",
  headOid: "",
  isStale: false,
  files: ["src/checkout/Address.tsx", "src/checkout/Payment.tsx"].map(
    (path) => ({
      path,
      previousPath: null,
      status: "modified",
      insertions: 1,
      deletions: 1,
      isBinary: false,
      pathBytes: null,
      previousPathBytes: null,
    }),
  ),
  patches: new Map([
    [
      "p:src/checkout/Address.tsx",
      "@@ -1,3 +1,3 @@\n export function Address({ street, unit }) {\n-  return <Text>{street}</Text>;\n+  return <Text>{street} {unit}</Text>;\n }\n",
    ],
    [
      "p:src/checkout/Payment.tsx",
      '@@ -1,3 +1,3 @@\n export function Payment() {\n-  return <Button title="Pay" />;\n+  return <Button title="Pay now" />;\n }\n',
    ],
  ]),
};
