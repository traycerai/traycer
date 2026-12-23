import { describe, expect, it } from "vitest";
import {
  landingDraftIntroShown,
  type LandingDraftIntro,
} from "../landing-draft-intro";

const INTRO: LandingDraftIntro = {
  kind: "task",
  environment: {
    id: "personal",
    bucket: "personal",
    ownerId: null,
    hostId: null,
  },
  badgeColor: null,
  openedAt: 1,
  accountId: "synthetic-owner",
  hostId: null,
};

describe("landingDraftIntroShown", () => {
  it("keeps an account's marked draft hidden without an admitted viewer", () => {
    expect(landingDraftIntroShown(INTRO, null)).toBe(false);
    expect(landingDraftIntroShown(INTRO, "another-synthetic-owner")).toBe(
      false,
    );
    expect(landingDraftIntroShown(INTRO, "synthetic-owner")).toBe(true);
  });
});
