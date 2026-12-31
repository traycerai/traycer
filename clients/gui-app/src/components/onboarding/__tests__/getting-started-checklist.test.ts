import { describe, expect, it } from "vitest";
import {
  gettingStartedVisibleCards,
  type GettingStartedFacts,
} from "@/components/onboarding/getting-started-checklist";

function facts(overrides: Partial<GettingStartedFacts>): GettingStartedFacts {
  return {
    providerSetUp: false,
    hasTask: false,
    hasSecret: false,
    hasSecondHost: false,
    creditsPayer: null,
    creditsAboveZero: false,
    thisComputersMove: "unknown",
    ...overrides,
  };
}

const ALL_BUT_CREDITS: GettingStartedFacts = facts({
  providerSetUp: true,
  hasTask: true,
  hasSecret: true,
  hasSecondHost: true,
});

describe("gettingStartedVisibleCards", () => {
  it("leaves credits out when no sandbox is staged in this window", () => {
    expect(
      gettingStartedVisibleCards(ALL_BUT_CREDITS).map((card) => card.id),
    ).toEqual(["provider", "task", "secret", "install"]);
  });

  it("shows the credits step while a sandbox is staged", () => {
    const staged = facts({
      ...ALL_BUT_CREDITS,
      creditsPayer: { type: "PERSONAL" },
    });
    expect(gettingStartedVisibleCards(staged).map((card) => card.id)).toEqual([
      "provider",
      "task",
      "secret",
      "install",
      "credits",
    ]);
  });

  it("invites the move while this computer's settings are not in Personal", () => {
    const notMoved = facts({
      ...ALL_BUT_CREDITS,
      thisComputersMove: "not_moved",
    });
    expect(gettingStartedVisibleCards(notMoved).map((card) => card.id)).toEqual(
      ["provider", "task", "secret", "move", "install"],
    );
  });

  it("keeps the move once this computer's settings are in Personal", () => {
    const moved = facts({ ...ALL_BUT_CREDITS, thisComputersMove: "moved" });
    expect(gettingStartedVisibleCards(moved).map((card) => card.id)).toContain(
      "move",
    );
  });

  it("keeps the move while a move is under way", () => {
    const moving = facts({ ...ALL_BUT_CREDITS, thisComputersMove: "moving" });
    expect(gettingStartedVisibleCards(moving).map((card) => card.id)).toContain(
      "move",
    );
  });

  it("leaves the move out where this computer cannot answer it", () => {
    // No local host, a host without the method, or a read that failed: a card
    // nobody can finish would hold the checklist open for ever.
    expect(
      gettingStartedVisibleCards(ALL_BUT_CREDITS).map((card) => card.id),
    ).not.toContain("move");
  });

  it("leaves the secret out on a computer in no environment", () => {
    const inNone = facts({ ...ALL_BUT_CREDITS, hasSecret: null });
    expect(gettingStartedVisibleCards(inNone).map((card) => card.id)).toEqual([
      "provider",
      "task",
      "install",
    ]);
  });
});
