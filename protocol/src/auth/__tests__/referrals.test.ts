import { describe, expect, it } from "vitest";
import { referralsSchema, type Referrals } from "../referrals";

const ANSWER: Referrals = {
  referralLink: "https://app.example.com/?ref=example",
  creditsPerReferral: 7,
  referredBy: null,
  stats: { totalReferrals: 1, convertedReferrals: 0, creditsEarned: 0 },
  referrals: [
    {
      handle: "example-handle",
      status: "SOMETHING_NEW",
      appliedAt: "2025-03-12T12:00:00.000Z",
      creditsGranted: 0,
    },
  ],
};

describe("referralsSchema", () => {
  it("keeps a status it does not know and drops fields it does not know", () => {
    expect(
      referralsSchema.parse({
        ...ANSWER,
        wasReferred: false,
        referrals: [{ ...ANSWER.referrals[0], note: "extra" }],
      }),
    ).toEqual(ANSWER);
  });

  it("refuses an answer with no creditsPerReferral", () => {
    const { creditsPerReferral: _, ...without } = ANSWER;

    expect(referralsSchema.safeParse(without).success).toBe(false);
  });
});
