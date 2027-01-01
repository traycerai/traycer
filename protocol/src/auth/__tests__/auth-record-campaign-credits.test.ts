import { describe, expect, it } from "vitest";
import {
  downgradeRecordAcrossMajors,
  upgradeRecordToVersion,
  type ValueOf,
} from "@traycer/protocol/framework/index";
import {
  authRecordRegistry,
  authenticatedUserResponseRecordV100,
  authenticatedUserResponseRecordV200,
  authenticatedUserResponseRecordV300,
} from "@traycer/protocol/auth/registry";
import type { AuthenticatedUserCampaignCredit } from "@traycer/protocol/auth";
import { creditLeft, member } from "./credit-left-fixture";

const teamCreditLeft = [{ ...member, account: creditLeft }];

type V200 = ValueOf<typeof authenticatedUserResponseRecordV200>;
type V300 = ValueOf<typeof authenticatedUserResponseRecordV300>;

const campaignCredits: AuthenticatedUserCampaignCredit[] = [
  {
    campaignId: "campaign-1",
    name: "Desktop offer",
    description: null,
    grantCredits: 500,
    remainingCredits: 320,
    endsAt: "2026-12-31T00:00:00.000Z",
  },
  {
    campaignId: "campaign-2",
    offerId: "campaign-1",
    name: "Launch bonus",
    description: "Thanks for trying it",
    grantCredits: 100,
    remainingCredits: 100,
    endsAt: "2027-01-31T00:00:00.000Z",
  },
];

function baseV200(): V200 {
  return {
    user: {
      id: "user-1",
      name: "Ada Lovelace",
      providerId: "provider-id-1",
      providerHandle: "ada",
      providerType: "GITHUB",
      email: "ada@example.com",
      avatarUrl: null,
      activatedAt: null,
      createdAt: new Date("2024-01-01T00:00:00.000Z"),
      updatedAt: new Date("2024-01-01T00:00:00.000Z"),
      lastSeenAt: null,
      privacyMode: false,
      isLearningEnabled: true,
    },
    userSubscription: {
      id: "sub-1",
      userID: "user-1",
      orgID: null,
      teamID: null,
      customerId: "cus_1",
      createdAt: new Date("2024-01-01T00:00:00.000Z"),
      updatedAt: new Date("2024-01-01T00:00:00.000Z"),
      subscriptionExpiry: null,
      trialEndsAt: null,
      subscriptionStatus: "PRO",
      hasPaymentMethod: true,
      isInTrial: false,
      rechargeRateSeconds: 3600,
    },
    payAsYouGoUsage: { allowPayAsYouGo: false },
    teamSubscriptions: [],
  };
}

function teamSubscriptions(seatAwaitingPayment: unknown) {
  const { userSubscription } = baseV200();
  const epoch = new Date("2024-01-01T00:00:00.000Z");
  return [
    {
      ...userSubscription,
      teamID: "team-1",
      totalPlanCredits: 0,
      hasActiveBundle: false,
      bundleSummary: { bundleTotal: 0, bundleConsumed: 0, bundleRemaining: 0 },
      seatAwaitingPayment,
      team: {
        id: "team-1",
        slug: "acme",
        avatarUrl: null,
        privacyMode: false,
        createdAt: epoch,
        updatedAt: epoch,
      },
    },
  ];
}

function baseV300(): V300 {
  return {
    ...baseV200(),
    environments: { personal: "env-personal", teams: [] },
    actingAs: null,
  };
}

describe("authenticated-user-response campaign credits and balances", () => {
  describe.each([
    ["major 2", authenticatedUserResponseRecordV200, baseV200],
    ["major 3", authenticatedUserResponseRecordV300, baseV300],
  ])("%s", (_label, record, base) => {
    it("preserves personal and team balances", () => {
      const parsed = record.schema.parse({
        ...base(),
        creditLeft,
        teamCreditLeft,
      });
      expect(parsed).toMatchObject({ creditLeft, teamCreditLeft });
    });

    it("keeps a budget from an older server without a low flag", () => {
      const { left, of, renewsAt } = member.budget;
      const parsed = record.schema.parse({
        ...base(),
        teamCreditLeft: [{ ...member, budget: { left, of, renewsAt } }],
      });
      expect(parsed.teamCreditLeft).toEqual([
        { ...member, budget: { ...member.budget, low: false } },
      ]);
    });

    it("drops only a malformed personal balance", () => {
      const parsed = record.schema.parse({
        ...base(),
        creditLeft: { ...creditLeft, total: -1 },
        teamCreditLeft,
      });
      expect(parsed.creditLeft).toBeUndefined();
      expect(parsed).toMatchObject({ user: base().user, teamCreditLeft });
    });

    it("keeps the member's balance when only the shared account is malformed", () => {
      const parsed = record.schema.parse({
        ...base(),
        teamCreditLeft: [{ ...member, account: { ...creditLeft, total: -1 } }],
      });
      expect(parsed.teamCreditLeft).toEqual([member]);
    });

    it("drops only a malformed seat allowance", () => {
      const parsed = record.schema.parse({
        ...base(),
        creditLeft,
        teamCreditLeft: [
          { ...member, budget: { ...member.budget, renewsAt: "soon" } },
        ],
      });
      expect(parsed.teamCreditLeft).toBeUndefined();
      expect(parsed).toMatchObject({ user: base().user, creditLeft });
    });

    it("keeps a team's seat awaiting payment", () => {
      const parsed = record.schema.parse({
        ...base(),
        teamSubscriptions: teamSubscriptions(true),
      });
      expect(parsed.teamSubscriptions).toEqual(teamSubscriptions(true));
    });

    it("drops only a malformed seat mark, not the team or the record", () => {
      const result = record.schema.safeParse({
        ...base(),
        teamSubscriptions: teamSubscriptions("yes"),
      });
      expect(result.success).toBe(true);
      if (!result.success) throw new Error("unreachable");
      expect(result.data.teamSubscriptions).toHaveLength(1);
      expect(
        result.data.teamSubscriptions[0].seatAwaitingPayment,
      ).toBeUndefined();
      expect(result.data.teamSubscriptions[0].team.slug).toBe("acme");
      expect(result.data.user).toEqual(base().user);
    });

    it("keeps campaign credits with and without an offerId", () => {
      const parsed = record.schema.parse({ ...base(), campaignCredits });
      expect(parsed.campaignCredits).toEqual(campaignCredits);
    });

    it("parses a body without campaignCredits, leaving it absent", () => {
      const parsed = record.schema.parse(base());
      expect(parsed.campaignCredits).toBeUndefined();
    });

    it.each([
      ["a string", "not-a-list"],
      ["an item missing name", [{ ...campaignCredits[0], name: undefined }]],
      [
        "a negative remainingCredits",
        [{ ...campaignCredits[0], remainingCredits: -5 }],
      ],
      [
        "an endsAt that is not a date",
        [{ ...campaignCredits[0], endsAt: "soon" }],
      ],
    ])("drops %s to undefined without rejecting the record", (_n, bad) => {
      const result = record.schema.safeParse({
        ...base(),
        campaignCredits: bad,
      });
      expect(result.success).toBe(true);
      if (!result.success) throw new Error("unreachable");
      expect(result.data.campaignCredits).toBeUndefined();
      expect(result.data.user).toEqual(base().user);
      expect(result.data.userSubscription).toEqual(base().userSubscription);
    });
  });

  it("strips campaign credits and balances on the frozen major-1 schema", () => {
    const parsed = authenticatedUserResponseRecordV100.schema.parse({
      ...baseV200(),
      campaignCredits,
      creditLeft,
      teamCreditLeft,
    });
    expect(parsed).not.toHaveProperty("creditLeft");
    expect(parsed).not.toHaveProperty("teamCreditLeft");
    expect(Object.hasOwn(parsed, "campaignCredits")).toBe(false);
  });

  it("strips the seat mark on the frozen major-1 schema", () => {
    const parsed = authenticatedUserResponseRecordV100.schema.parse({
      ...baseV200(),
      teamSubscriptions: teamSubscriptions(true),
    });
    expect(parsed.teamSubscriptions).toHaveLength(1);
    expect(parsed.teamSubscriptions[0]).not.toHaveProperty(
      "seatAwaitingPayment",
    );
  });

  describe("bridges", () => {
    const registry = authRecordRegistry["authenticated-user-response"];

    it("keeps campaignCredits on 3 to 2", () => {
      const result = downgradeRecordAcrossMajors(registry, 3, 2, {
        ...baseV300(),
        campaignCredits,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      expect(
        authenticatedUserResponseRecordV200.schema.parse(result.value)
          .campaignCredits,
      ).toEqual(campaignCredits);
    });

    it("drops campaignCredits on 2 to 1", () => {
      const result = downgradeRecordAcrossMajors(registry, 2, 1, {
        ...baseV200(),
        campaignCredits,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      expect(Object.hasOwn(result.value, "campaignCredits")).toBe(false);
      expect(
        Object.hasOwn(
          authenticatedUserResponseRecordV100.schema.parse(result.value),
          "campaignCredits",
        ),
      ).toBe(false);
    });

    it("drops campaign credits and balances on 3 to 1", () => {
      const result = downgradeRecordAcrossMajors(registry, 3, 1, {
        ...baseV300(),
        creditLeft,
        teamCreditLeft,
        campaignCredits,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      expect(Object.hasOwn(result.value, "campaignCredits")).toBe(false);
      expect(result.value).not.toHaveProperty("creditLeft");
      expect(result.value).not.toHaveProperty("teamCreditLeft");
    });

    it("keeps campaignCredits on 2 to 3", () => {
      const upgraded = upgradeRecordToVersion(
        registry,
        { major: 2, minor: 0 },
        { major: 3, minor: 0 },
        { ...baseV200(), campaignCredits },
      );
      expect(
        authenticatedUserResponseRecordV300.schema.parse(upgraded)
          .campaignCredits,
      ).toEqual(campaignCredits);
    });
  });
});
