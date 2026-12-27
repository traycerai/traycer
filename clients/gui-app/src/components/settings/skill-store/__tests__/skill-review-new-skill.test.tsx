import "../../../../../__tests__/test-browser-apis";
import { waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  chooseMode,
  minutesAgo,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";
import {
  changeOn,
  decide,
  newSkillReviewShowing,
  newSkillWaiting,
  onceAccepted,
  openReviewAt,
  reviewShowing,
  shellOf,
  skillWaiting,
} from "./skill-review-steps-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () => ({ hosts: [] }),
  }),
);

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

describe("a review of a new skill", () => {
  it("starts each new skill on how new skills start here, and Accept carries the choice made on that skill", async () => {
    const shell = shellOf(
      newSkillWaiting("new-a", 60),
      newSkillWaiting("new-b", 90),
    );
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    expect(onceAccepted(review)).toBe("Supervised");
    await chooseMode(user, review, "Mode", "Self-evolving");
    expect(onceAccepted(review)).toBe("Self-evolving");

    await decide(user, review, "Approve");

    review = await newSkillReviewShowing("new-b");
    expect(onceAccepted(review)).toBe("Supervised");
    await decide(user, review, "Approve");
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(2);
    });
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "new-a",
        base: null,
        replaced: ["new-a-w"],
        result: { version: "new-a-w" },
        reason: "Accepted",
        mode: "self_evolving",
      },
      {
        kind: "reconcile",
        skillId: "new-b",
        base: null,
        replaced: ["new-b-w"],
        result: { version: "new-b-w" },
        reason: "Accepted",
        mode: "supervised",
      },
    ]);
  });

  it("advances to the next skill after deciding from a later tab of a competing-changes skill", async () => {
    const alpha = skillWaiting("alpha", [
      changeOn("alpha", "alpha-bot", minutesAgo(90)),
      changeOn("alpha", "alpha-late", minutesAgo(30)),
    ]);
    const beta = skillWaiting("beta", [
      changeOn("beta", "beta-w", minutesAgo(60)),
    ]);
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    // The newest change is the first tab and opens first.
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-late");
    expect(within(review).getByText("1 of 2")).toBeTruthy();

    const tabs = within(review).getAllByRole("tab");
    const olderTab = tabs.at(1);
    if (olderTab === undefined) throw new Error("expected competing tab");
    await user.click(olderTab);
    await waitFor(() => {
      expect(within(review).getByText("alpha-bot")).toBeTruthy();
    });

    await decide(user, review, "Decline both");
    const next = await reviewShowing("beta", "beta-w");
    expect(within(next).queryByText(/\d+ of \d+/)).toBeNull();
  });
});
