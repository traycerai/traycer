import { expect, it, vi } from "vitest";
import type { AuthenticatedUserCampaignCredit } from "@traycer/protocol/auth";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";
import { offerRows, timeLeft } from "../credits";

// The screen's native UI modules do not load in Node.
vi.mock("react-native", () => ({}));
vi.mock("../../controls", () => ({}));
vi.mock("../../frame", () => ({}));
vi.mock("../../../appearance", () => ({}));

const endsAt = "2026-02-01T00:00:00.000Z";

function offer(id: string, claim: CreditOffer["claim"]): CreditOffer {
  return {
    id,
    name: id,
    description: null,
    grantCredits: 10,
    startsAt: "2026-01-01T00:00:00.000Z",
    endsAt,
    claim,
    remainingCredits: null,
  };
}

it("lists a held offer once, an active one as claimed, and drops a revoked one", () => {
  const held: AuthenticatedUserCampaignCredit = {
    campaignId: "held",
    name: "held",
    description: null,
    grantCredits: 10,
    remainingCredits: 4,
    endsAt,
  };
  const rows = offerRows(
    [held],
    [
      offer("held", "active"),
      offer("lagging", "active"),
      offer("open", "none"),
      offer("gone", "sold_out"),
      offer("revoked", "revoked"),
    ],
  );
  expect(rows).toEqual([
    { kind: "claimed", offer: held },
    {
      kind: "claimed",
      offer: {
        campaignId: "lagging",
        name: "lagging",
        description: null,
        grantCredits: 10,
        remainingCredits: 10,
        endsAt,
      },
    },
    { kind: "claimable", offer: offer("open", "none") },
    { kind: "claimable", offer: offer("gone", "sold_out") },
  ]);
});

it.each([
  [-5, "1 minute left"],
  [2, "2 minutes left"],
  [60, "1 hour left"],
  [150, "3 hours left"],
  [1_439, "24 hours left"],
  [1_440, "1 day left"],
  [2_880, "2 days left"],
  [65_000, "2 months left"],
])("words %i minutes as %s", (minutes, words) => {
  const now = Date.parse(endsAt) - minutes * 60_000;
  expect(timeLeft(endsAt, now)).toBe(words);
});
