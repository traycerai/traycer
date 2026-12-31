import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  PrDetailCore,
  PrReviewThread,
} from "@traycer/protocol/host/pr-schemas";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import {
  buildPrDescriptionQuote,
  buildPrFileQuote,
  buildPrReviewThreadQuote,
  prQuoteParts,
} from "@/lib/pr/pr-quote";

const CORE: PrDetailCore = {
  observedAt: 1_000,
  githubHost: "github.com",
  base: { owner: "acme", repo: "widgets", prNumber: 7 },
  prUrl: "https://github.com/acme/widgets/pull/7",
  state: "open",
  isDraft: false,
  title: "Add feature X",
  body: "Draws the field.\n\nThen the petals.",
  author: { login: "author", avatarUrl: null },
  baseRefName: "main",
  headRefName: "feature/x",
  headRefOid: "abc123",
  additions: 10,
  deletions: 2,
  checksRollup: null,
  reviewDecision: null,
  reviewRequests: [],
  commentCount: 0,
  updatedAt: 1_000,
  mergedAt: null,
  repoIdentifier: { owner: "acme", repo: "widgets" },
  repoRole: "superproject",
  linkGroupKey: null,
  owners: [],
};

const THREAD: PrReviewThread = {
  id: "thread-1",
  reviewId: null,
  path: "src/field.ts",
  line: 42,
  originalLine: 42,
  side: "right",
  subject: "line",
  isResolved: false,
  isOutdated: false,
  diffHunk: "@@ -1 +1 @@\n-old\n+new",
  comments: [
    {
      id: "comment-1",
      author: { login: "octocat", avatarUrl: null },
      body: "Can we memoize it?",
      createdAt: 1_000,
      url: null,
    },
  ],
  totalCommentCount: 1,
};

function lines(blocks: ReadonlyArray<JsonContent>): readonly string[] {
  return blocks.map((block) =>
    (block.content ?? []).map((node) => node.text ?? "").join(""),
  );
}

function shownParts(quote: JsonContent) {
  const parts = prQuoteParts(quote);
  if (parts === null) return null;
  return {
    slug: parts.slug,
    body: lines(parts.body),
    source: lines(parts.source),
  };
}

describe("prQuoteParts", () => {
  it("parts an inline comment from where it was made", () => {
    expect(shownParts(buildPrReviewThreadQuote(CORE, THREAD))).toEqual({
      slug: "acme/widgets#7",
      body: ["Can we memoize it?"],
      source: [
        "PR acme/widgets#7",
        "inline comment octocat",
        "src/field.ts:42",
      ],
    });
  });

  it("keeps every paragraph of a description in the body", () => {
    expect(shownParts(buildPrDescriptionQuote(CORE))).toEqual({
      slug: "acme/widgets#7",
      body: ["Draws the field.", "", "Then the petals."],
      source: ["PR acme/widgets#7 · description"],
    });
  });

  it("takes what a file quote names as its body", () => {
    const quote = buildPrFileQuote(CORE, {
      path: "src/field.ts",
      additions: 3,
      deletions: 1,
      changeType: "modified",
    });

    expect(shownParts(quote)).toEqual({
      slug: "acme/widgets#7",
      body: ["file src/field.ts · +3 -1"],
      source: ["PR acme/widgets#7"],
    });
  });

  it("answers nothing for a quote that names no pull request", () => {
    const quote = buildQuoteBlockquote({
      text: "PR reviews take a day.",
      fenceLanguage: null,
    });

    expect(prQuoteParts(quote)).toBeNull();
  });
});
