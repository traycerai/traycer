import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { PrDetailCore } from "@traycer/protocol/host/pr-schemas";
import { attachedPrQuote } from "@/lib/composer/attached-pr-quotes";
import {
  buildPrActivityQuote,
  buildPrCheckQuote,
  buildPrDescriptionQuote,
  buildPrFileQuote,
  buildPrOverviewQuote,
} from "@/lib/pr/pr-quote";

const CORE: PrDetailCore = {
  observedAt: 1_000,
  githubHost: "github.com",
  base: { owner: "acme", repo: "garden", prNumber: 482 },
  prUrl: "https://github.com/acme/garden/pull/482",
  state: "open",
  isDraft: false,
  title: "Grow the field",
  body: "Adds petals.\n\nAnd a sun.",
  author: { login: "maria", avatarUrl: null },
  baseRefName: "main",
  headRefName: "field",
  headRefOid: "abc123",
  additions: 10,
  deletions: 2,
  checksRollup: null,
  reviewDecision: null,
  reviewRequests: [],
  commentCount: 0,
  updatedAt: 1_000,
  mergedAt: null,
  repoIdentifier: { owner: "acme", repo: "garden" },
  repoRole: "superproject",
  linkGroupKey: null,
  owners: [],
};

const slug = "acme/garden#482";

describe("the card of each quote the pull request view builds", () => {
  it.each<{
    name: string;
    quote: JsonContent;
    text: string;
    origin: string | null;
  }>([
    {
      name: "the pull request",
      quote: buildPrOverviewQuote(CORE),
      text: "Adds petals.\n\nAnd a sun.",
      origin: "open · field → main · Grow the field",
    },
    {
      name: "its description",
      quote: buildPrDescriptionQuote(CORE),
      text: "Adds petals.\n\nAnd a sun.",
      origin: "description",
    },
    {
      name: "a description with nothing in it",
      quote: buildPrDescriptionQuote({ ...CORE, body: null }),
      text: "description",
      origin: null,
    },
    {
      name: "a comment",
      quote: buildPrActivityQuote(CORE, {
        kind: "comment",
        id: "c1",
        author: { login: "noor", avatarUrl: null },
        body: "Lower the sun.",
        createdAt: 1,
      }),
      text: "Lower the sun.",
      origin: "comment noor",
    },
    {
      name: "a check",
      quote: buildPrCheckQuote(CORE, {
        name: "build",
        workflowName: null,
        event: null,
        appName: null,
        appLogoUrl: null,
        description: null,
        status: "completed",
        conclusion: "failure",
        detailsUrl: "https://ci.example/482",
      }),
      text: "check build · Failure\nhttps://ci.example/482",
      origin: null,
    },
    {
      name: "a file",
      quote: buildPrFileQuote(CORE, {
        path: "src/petal.tsx",
        additions: 12,
        deletions: 4,
        changeType: "modified",
      }),
      text: "file src/petal.tsx · +12 -4",
      origin: null,
    },
  ])("reads $name", ({ quote, text, origin }) => {
    expect(attachedPrQuote(quote)).toMatchObject({
      slug,
      text,
      origin,
    });
  });
});
