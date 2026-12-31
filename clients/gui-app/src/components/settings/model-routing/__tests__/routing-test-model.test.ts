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
  type TestRow,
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

type Match = TierCandidatePreview["matches"][number];

function match(model: string): Match {
  return { model, profileId: "spare", skipReason: null, skipLabel: null };
}

function testInput(
  profiles: readonly ProviderProfile[],
  walk: TestWalk,
): Parameters<typeof testRows>[0] {
  return {
    draft: DRAFT,
    steps: problemSteps(DRAFT, "rate_limit"),
    subject: SUBJECT,
    accounts: testAccounts(profiles, new Map()),
    accountId: "current",
    model: null,
    tier: TIER,
    walk,
    problem: "rate_limit",
    catalogOf: () => ({ models: [], pending: false, complete: true }),
    providerNotice: () => null,
    modelName: (_candidate, model) => model,
    accountName: (_harnessId, profileId) => profileId,
  };
}

/** Each row as "number name — note", with `>` on the one the chat goes to. */
function drawn(rows: readonly TestRow[]): readonly string[] {
  return rows.map((row) =>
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

function lines(
  profiles: readonly ProviderProfile[],
  walk: TestWalk,
): readonly string[] {
  return drawn(testRows(testInput(profiles, walk)));
}

const current = account("current", "hard_limit", "authenticated");
const answered: TestWalk = {
  kind: "answered",
  preview: [preview([match("opus"), match("sonnet")])],
};

describe("testRows", () => {
  it("shows a tier's matches as far as the first one the chat can go to", () => {
    const skipped = (model: string) => ({
      ...match(model),
      skipReason: "profile_unavailable",
      skipLabel: "used up",
    });
    expect(
      lines([current], {
        kind: "answered",
        preview: [
          preview([
            skipped("a"),
            skipped("b"),
            skipped("c"),
            match("d"),
            match("e"),
          ]),
        ],
      }).slice(1, 6),
    ).toEqual([
      "- a Skipped, used up",
      "- b Skipped, used up",
      "- c Skipped, used up",
      "> 1 d on spare",
      "2 1 more matching *",
    ]);
  });

  it("keeps a model's row on each account apart", () => {
    const rows = testRows(
      testInput([current], {
        kind: "answered",
        preview: [
          preview([
            {
              ...match("sonnet"),
              profileId: "other",
              skipReason: "profile_unavailable",
              skipLabel: "used up",
            },
            match("sonnet"),
          ]),
        ],
      }),
    );
    expect(drawn(rows)).toContain("> 1 sonnet on spare");
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it("counts the rows behind the roll-up only when the chat can go to one", () => {
    const skipped = (model: string) => ({
      ...match(model),
      skipReason: "profile_unavailable",
      skipLabel: "used up",
    });
    const rolledUp = (matches: readonly Match[]) =>
      lines([current], {
        kind: "answered",
        preview: [preview([match("a"), match("b"), match("c"), ...matches])],
      }).find((row) => row.includes("more matching"));

    expect(rolledUp([skipped("d"), skipped("e")])).toBe(
      "- 2 more matching * Skipped, used up",
    );
    expect(rolledUp([skipped("d"), match("e")])).toBe("4 2 more matching *");
  });

  it("says why a provider can't run a row in the tier card's words", () => {
    const notice = "No Claude Code account signed in";
    expect(
      drawn(
        testRows({
          ...testInput([current], {
            kind: "answered",
            preview: [
              {
                ...preview([]),
                skipReason: "catalog_unavailable",
                skipLabel: "model list unavailable",
              },
            ],
          }),
          providerNotice: () => notice,
        }),
      ),
    ).toContain(`- * ${notice}`);
  });

  it("never sends a signed-out chat to the signed-out account, or past it", () => {
    const rows = drawn(
      testRows({
        ...testInput([current], {
          kind: "answered",
          preview: [
            preview([
              { ...match("sonnet"), profileId: "current" },
              match("haiku"),
            ]),
          ],
        }),
        problem: "auth",
      }),
    );
    expect(rows).toContain("1 sonnet on current");
    expect(rows.filter((row) => row.startsWith(">"))).toEqual([]);
  });

  it("claims no next model while one of the tier's accounts is unheard from", () => {
    const rows = drawn(
      testRows({
        ...testInput([current], answered),
        catalogOf: () => ({ models: [], pending: true, complete: false }),
      }),
    );
    expect(rows).toContain("1 sonnet on spare");
    expect(rows.filter((row) => row.startsWith(">"))).toEqual([]);
  });

  it("does not wait for a later row's provider to name an earlier row", () => {
    const tier = {
      id: "standard",
      candidates: [
        ...TIER.candidates,
        {
          harnessId: "codex" as const,
          modelFamily: "*",
          reasoningEffort: null,
        },
      ],
    };
    const rows = drawn(
      testRows({
        ...testInput([current], answered),
        tier,
        catalogOf: (harnessId) => ({
          models: [],
          pending: harnessId === "codex",
          complete: harnessId !== "codex",
        }),
      }),
    );
    expect(rows.filter((row) => row.startsWith(">"))).toEqual([
      "> 1 sonnet on spare",
    ]);
  });

  it("says it couldn't check when the answer has nothing on the tier", () => {
    expect(lines([current], { kind: "answered", preview: [] })).toContain(
      "1 Couldn’t check the next models",
    );
    expect(
      lines([current], { kind: "answered", preview: [] }).filter((row) =>
        row.startsWith(">"),
      ),
    ).toEqual([]);
  });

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
