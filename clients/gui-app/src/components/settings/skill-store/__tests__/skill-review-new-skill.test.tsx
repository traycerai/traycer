import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  chooseMode,
  minutesAgo,
  labeledModeSelectOf,
  modeValue,
  mountSkillsPage,
  unmountSkillsPage,
  type ListedSkill,
} from "./skill-store-test-support";
import {
  skillWaiting,
  changeOn,
  shellOf,
  openReviewAt,
  reviewShowing,
  decide,
  stepButton,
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

/** A skill nobody has shared or used, with one change waiting: its review is a new skill's. */
function newSkillWaiting(skillId: string, minutes: number): ListedSkill {
  return {
    ...skillWaiting(skillId, [
      changeOn(skillId, `${skillId}-w`, minutesAgo(minutes)),
    ]),
    shared: null,
    inUse: null,
  };
}

/** The review of a new skill, once it shows its "Mode" choice. */
async function newSkillReviewShowing(skillId: string): Promise<HTMLElement> {
  const review = await screen.findByRole("dialog", { name: skillId });
  await within(review).findByRole("combobox", { name: "Mode" });
  return review;
}

/** Which setting a new skill's "Mode" dropdown currently shows. */
function onceAccepted(review: HTMLElement): string {
  return modeValue(labeledModeSelectOf(review, "Mode"));
}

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

  it("starts a new skill on how new skills start here again when the arrows step away from it and back, without deciding", async () => {
    const shell = shellOf(
      newSkillWaiting("new-a", 60),
      newSkillWaiting("new-b", 90),
    );
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    await chooseMode(user, review, "Mode", "Self-evolving");
    expect(onceAccepted(review)).toBe("Self-evolving");

    await user.click(stepButton(review, "Next change"));
    review = await newSkillReviewShowing("new-b");
    expect(onceAccepted(review)).toBe("Supervised");
    await user.click(stepButton(review, "Previous change"));

    review = await newSkillReviewShowing("new-a");
    expect(onceAccepted(review)).toBe("Supervised");
    expect(shell.writes()).toEqual([]);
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
