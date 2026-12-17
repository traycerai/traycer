import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SkillStoreShell,
  answered,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type WaitingChange,
} from "./skill-store-test-support";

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

afterEach(unmountSkillsPage);

/** A frozen skill, so the change waiting on it is all a review has to say. */
function skillWaiting(
  skillId: string,
  waiting: readonly WaitingChange[],
): ListedSkill {
  return listedSkill({ skillId, frozen: true, waiting });
}

/** A change waiting for `minutes`; its reason is its version, which names the change a review shows. */
function changeOn(
  skillId: string,
  version: string,
  minutes: number,
): WaitingChange {
  return waitingChange({
    version,
    name: skillId,
    reason: version,
    at: minutesAgo(minutes),
  });
}

/** Three skills with one change each, in Needs approval's order: alpha's has waited longest. */
function threeSkills(): {
  readonly alpha: ListedSkill;
  readonly beta: ListedSkill;
  readonly gamma: ListedSkill;
} {
  return {
    alpha: skillWaiting("alpha", [changeOn("alpha", "alpha-w", 90)]),
    beta: skillWaiting("beta", [changeOn("beta", "beta-w", 60)]),
    gamma: skillWaiting("gamma", [changeOn("gamma", "gamma-w", 30)]),
  };
}

/** A store whose decision settles every change waiting on the skill, as the real one does. */
function shellOf(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  for (const skill of skills) {
    shell.addVersion(
      `${skill.skillId}-v1`,
      { "SKILL.md": "old line\n" },
      { name: skill.skillId },
    );
    for (const change of skill.waiting) {
      shell.addVersion(
        change.version,
        { "SKILL.md": `${change.version} wording\n` },
        { name: skill.skillId },
      );
    }
  }
  shell.onWrite = (operation) => {
    const skillId = String(operation.skillId);
    shell.skills = shell.skills.map((skill) =>
      skill.skillId === skillId ? { ...skill, waiting: [] } : skill,
    );
    return answered({ outcome: "live", skillId, version: `${skillId}-v1` });
  };
  return shell;
}

/** Opens the review of one line of Needs approval, counted from the longest waiting. */
async function openReviewAt(
  user: UserEvent,
  index: number,
): Promise<HTMLElement> {
  const strip = await screen.findByRole("region", { name: "Needs approval" });
  await user.click(
    within(strip).getAllByRole("button", { name: "Review" })[index],
  );
  return screen.findByRole("dialog");
}

/** The open review, once it shows this change of this skill. */
async function reviewShowing(
  skillId: string,
  version: string,
): Promise<HTMLElement> {
  const review = await screen.findByRole("dialog", { name: skillId });
  await within(review).findByText(version);
  return review;
}

async function decide(
  user: UserEvent,
  review: HTMLElement,
  choice: "Accept" | "Decline",
): Promise<void> {
  const button = await waitFor(() => {
    const found = within(review).getByRole("button", { name: choice });
    if (found.hasAttribute("disabled")) throw new Error(`${choice} is off`);
    return found;
  });
  await user.click(button);
}

function stepButton(
  review: HTMLElement,
  name: "Previous change" | "Next change",
): HTMLElement {
  return within(review).getByRole("button", { name });
}

function refocus(): void {
  fireEvent(window, new Event("focus"));
}

describe("a review that steps through the changes waiting", () => {
  it("stays open on the next change after Accept, counting what is left", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    const review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();

    await decide(user, review, "Accept");

    const next = await reviewShowing("gamma", "gamma-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "beta",
        base: "beta-v1",
        replaced: ["beta-w"],
        result: { version: "beta-w" },
        reason: "Accepted",
      },
    ]);
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });

  it("closes after the last change is decided, and leaves the earlier ones in Needs approval", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 2);
    await reviewShowing("gamma", "gamma-w");

    await decide(user, review, "Decline");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await waitFor(() => {
      expect(
        within(strip).queryByRole("button", { name: "gamma" }),
      ).toBeNull();
    });
    expect(within(strip).getByRole("button", { name: "alpha" })).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "beta" })).toBeTruthy();
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });

  it("passes over the decided skill's other changes, which the decision settled with it", async () => {
    const alpha = skillWaiting("alpha", [
      changeOn("alpha", "alpha-w1", 90),
      changeOn("alpha", "alpha-w2", 60),
    ]);
    const beta = skillWaiting("beta", [changeOn("beta", "beta-w", 30)]);
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w1");

    await decide(user, review, "Accept");

    await reviewShowing("beta", "beta-w");
    expect(shell.writes()).toHaveLength(1);
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });
});

describe("the stepper in a review's header", () => {
  it("is not drawn when only one change waits", async () => {
    const alpha = skillWaiting("alpha", [changeOn("alpha", "alpha-w", 30)]);
    mountSkillsPage(shellOf(alpha), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);

    const review = await reviewShowing("alpha", "alpha-w");

    expect(
      within(review).queryByRole("button", { name: "Previous change" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Next change" }),
    ).toBeNull();
  });

  it("moves to the change before or after without deciding anything, and ends at the first and the last", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(stepButton(review, "Previous change").hasAttribute("disabled")).toBe(
      true,
    );

    await user.click(stepButton(review, "Next change"));
    review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();

    await user.click(stepButton(review, "Next change"));
    review = await reviewShowing("gamma", "gamma-w");
    expect(within(review).getByText("3 of 3")).toBeTruthy();
    expect(stepButton(review, "Next change").hasAttribute("disabled")).toBe(
      true,
    );

    await user.click(stepButton(review, "Previous change"));
    review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("drops a change another admin decided from the count when the list is read again", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    shell.skills = [alpha, beta, { ...gamma, waiting: [] }];

    refocus();

    expect(await within(review).findByText("1 of 2")).toBeTruthy();
  });

  it("counts a change that arrives when the list is read again, and moves the place of those after it", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    shell.skills = [
      skillWaiting("zeta", [changeOn("zeta", "zeta-w", 120)]),
      alpha,
      beta,
      gamma,
    ];

    refocus();

    expect(await within(review).findByText("2 of 4")).toBeTruthy();
  });
});
