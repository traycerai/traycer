import { describe, expect, it } from "vitest";
import type { TierCandidatePreview } from "@traycer/protocol/host/fallback-policy";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { legacyProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { draftFromPolicy, seededRoutingPolicy } from "../routing-draft";
import {
  problemSteps,
  testAccounts,
  testLead,
  testRows,
  testTiers,
  type TestSubject,
  type TestWalk,
} from "../routing-test-model";

const SUBJECT: TestSubject = {
  harnessId: "claude",
  model: "opus",
  label: "Opus",
};

const TIER = {
  id: "standard",
  candidates: [
    { harnessId: "claude" as const, modelFamily: "*", reasoningEffort: null },
  ],
};

const DRAFT = draftFromPolicy(
  {
    ...seededRoutingPolicy(),
    enabled: true,
    tierGroups: [TIER],
    defaultTierGroupId: "standard",
  },
  null,
);

function account(
  profileId: string,
  rateLimitStatus: ProviderProfile["rateLimitStatus"],
  authStatus: ProviderProfile["auth"]["status"],
): ProviderProfile {
  return {
    ...legacyProfile({
      profileId,
      label: profileId,
      kind: "managed",
      enabled: true,
      authStatus,
    }),
    rateLimitStatus,
  };
}

function preview(
  matches: TierCandidatePreview["matches"],
): TierCandidatePreview {
  return {
    groupId: "standard",
    candidateIndex: 0,
    harnessId: "claude",
    modelFamily: "*",
    reasoningEffort: null,
    resolvedModel: matches[0]?.model ?? null,
    profileId: null,
    skipReason: matches.length === 0 ? "family-unmatched" : null,
    skipLabel: null,
    warnings: [],
    matches,
  };
}

function match(model: string) {
  return { model, profileId: "spare", skipReason: null, skipLabel: null };
}

/** Each row as "number name — note", with `>` on the one the chat goes to. */
function lines(
  profiles: readonly ProviderProfile[],
  walk: TestWalk,
): readonly string[] {
  return testRows({
    draft: DRAFT,
    steps: problemSteps(DRAFT, "rate_limit"),
    subject: SUBJECT,
    accounts: testAccounts(profiles, new Map()),
    accountId: "current",
    model: null,
    tier: TIER,
    walk,
    modelName: (_candidate, model) => model,
    accountName: (_harnessId, profileId) => profileId,
  }).map((row) =>
    [
      row.goesHere ? ">" : "",
      row.number === null ? "-" : String(row.number),
      row.name,
      row.note ?? "",
    ]
      .join(" ")
      .trim(),
  );
}

const current = account("current", "hard_limit", "authenticated");
const answered: TestWalk = {
  kind: "answered",
  preview: [preview([match("opus"), match("sonnet")])],
};

describe("testRows", () => {
  it("tries an account with room before a near-limit one and says why others can't", () => {
    expect(
      lines(
        [
          current,
          account("used", "hard_limit", "authenticated"),
          account("near", "near_limit", "authenticated"),
          account("out", "ok", "unauthenticated"),
          account("room", "ok", "authenticated"),
          { ...account("off", "ok", "authenticated"), enabled: false },
        ],
        answered,
      ),
    ).toEqual([
      "> 1 Opus on room",
      "2 Opus on near",
      "- Opus on used Skipped, used up",
      "- Opus on out Skipped, signed out",
      // The stopped model itself is not offered again as the next model.
      "3 sonnet on spare",
      "4 Wait for the reset, up to 6 hours",
      "5 Notify you",
    ]);
  });

  it("names both of two accounts of one standing, since either may have more room", () => {
    expect(
      lines(
        [
          current,
          account("near-a", "near_limit", "authenticated"),
          account("room-a", "ok", "authenticated"),
          account("near-b", "near_limit", "authenticated"),
          account("room-b", "ok", "authenticated"),
        ],
        answered,
      ).slice(0, 3),
    ).toEqual([
      "> 1 Opus on room-a or room-b, whichever has more room left",
      "2 Opus on near-a or near-b, whichever has more room left",
      "3 sonnet on spare",
    ]);
  });

  it("counts three or more accounts of one standing instead of naming them", () => {
    expect(
      lines(
        [
          current,
          account("a", "ok", "authenticated"),
          account("b", "ok", "authenticated"),
          account("c", "ok", "authenticated"),
        ],
        answered,
      ).slice(0, 2),
    ).toEqual([
      "> 1 Opus on whichever of 3 accounts has the most room left",
      "2 sonnet on spare",
    ]);
  });

  // The computer takes a known account without reading the unknown one.
  it("goes to a known account beside one whose usage is not known", () => {
    expect(
      lines(
        [
          current,
          account("new", "unknown", "authenticated"),
          account("near", "near_limit", "authenticated"),
        ],
        answered,
      ).slice(0, 2),
    ).toEqual(["> 1 Opus on near", "- Opus on new Usage not known"]);
  });

  it("claims no destination when only an account of unknown usage could take the chat", () => {
    expect(
      lines(
        [
          current,
          account("new", "unknown", "authenticated"),
          account("used", "hard_limit", "authenticated"),
        ],
        answered,
      ),
    ).toEqual([
      "- Opus on new Usage not known",
      "- Opus on used Skipped, used up",
      "1 sonnet on spare",
      "2 Wait for the reset, up to 6 hours",
      "3 Notify you",
    ]);
  });

  it("claims no destination past a tier the computer hasn't answered for", () => {
    expect(lines([current], { kind: "pending" })).toEqual([
      "- Another Claude Code account Skipped, no other account",
      "1 Checking the next models…",
      "2 Wait for the reset, up to 6 hours",
      "3 Notify you",
    ]);
  });
});

describe("testLead", () => {
  it("names the default tier for a model no tier lists, and says routing is off", () => {
    const policy = {
      ...seededRoutingPolicy(),
      tierGroups: [{ id: "standard", candidates: [] }],
      defaultTierGroupId: "standard",
    };
    const tiers = testTiers(policy, SUBJECT, null);

    expect(
      testLead({
        enabled: false,
        tierStep: true,
        subject: SUBJECT,
        tiers,
      }),
    ).toBe(
      "Model routing is off, so nothing moves by itself. With it on: Opus isn’t in any tier, so Standard is used.",
    );
  });
});
