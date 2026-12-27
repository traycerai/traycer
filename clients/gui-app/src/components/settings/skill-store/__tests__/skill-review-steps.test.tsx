import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillListAnswer } from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import { RELEASE_TASK } from "./skill-list-world";
import { box, groupBy, openFilter } from "./skill-store-list-test-support";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  chooseMode,
  findNotice,
  listedSkill,
  minutesAgo,
  labeledModeSelectOf,
  modeValue,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  noticeIsShown,
  queryNeedsApprovalRowButton,
  said,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type WaitingChange,
  openNeedsApproval,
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

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

const CHANGED = "This changed while you were looking.";

/** A supervised skill, so the change waiting on it is all a review has to say. */
function skillWaiting(
  skillId: string,
  waiting: readonly WaitingChange[],
): ListedSkill {
  return listedSkill({ skillId, mode: "supervised", waiting });
}

/** A change made at `at`; its reason is its version, which names the change a review shows. */
function changeOn(skillId: string, version: string, at: number): WaitingChange {
  return waitingChange({ version, name: skillId, reason: version, at });
}

/** Three skills with one change each, in Needs approval's order: alpha's is the newest. */
function threeSkills(): {
  readonly alpha: ListedSkill;
  readonly beta: ListedSkill;
  readonly gamma: ListedSkill;
} {
  return {
    alpha: skillWaiting("alpha", [
      changeOn("alpha", "alpha-w", minutesAgo(30)),
    ]),
    beta: skillWaiting("beta", [changeOn("beta", "beta-w", minutesAgo(60))]),
    gamma: skillWaiting("gamma", [
      changeOn("gamma", "gamma-w", minutesAgo(90)),
    ]),
  };
}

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

/** Two skills whose changes were made at the same moment. */
function sameMoment(): {
  readonly alpha: ListedSkill;
  readonly beta: ListedSkill;
} {
  const at = minutesAgo(30);
  return {
    alpha: skillWaiting("alpha", [changeOn("alpha", "alpha-w", at)]),
    beta: skillWaiting("beta", [changeOn("beta", "beta-w", at)]),
  };
}

/**
 * A store whose decision settles every change waiting on the skill, as the
 * real one does. A new skill it accepts is in use afterwards.
 */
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
    shell.skills = shell.skills.map((skill) => {
      if (skill.skillId !== skillId) return skill;
      if (skill.shared !== null || skill.inUse !== null)
        return { ...skill, waiting: [] };
      const [accepted] = skill.waiting;
      return {
        ...skill,
        waiting: [],
        shared: accepted.version,
        inUse: {
          version: accepted.version,
          name: skillId,
          description: null,
          places: [{ kind: "environment" }],
          changedAt: Date.now(),
        },
      };
    });
    return answered({ outcome: "live", skillId, version: `${skillId}-v1` });
  };
  return shell;
}

/** Opens the review of one row of Needs approval, counted from the newest. */
async function openReviewAt(
  user: UserEvent,
  index: number,
): Promise<HTMLElement> {
  const strip = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(strip, false)[index]);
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

/** The skills on Needs approval's rows, in order, also while a review hides the page behind it. */
function needsApprovalNames(): string[] {
  return needsApprovalRowButtons(
    screen.getByRole("table", { name: "Needs approval", hidden: true }),
    true,
  ).map(said);
}

async function decide(
  user: UserEvent,
  review: HTMLElement,
  choice: "Approve" | "Decline" | "Decline both",
): Promise<void> {
  const button = await waitFor(() => {
    const found = within(review).getByRole("button", { name: choice });
    if (found.hasAttribute("disabled")) throw new Error(`${choice} is off`);
    return found;
  });
  await user.click(button);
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

function stepButton(
  review: HTMLElement,
  name: "Previous change" | "Next change",
): HTMLElement {
  return within(review).getByRole("button", { name });
}

function decisionsAreOff(review: HTMLElement): boolean {
  return (["Approve", "Decline"] as const).every((choice) =>
    within(review)
      .getByRole("button", { name: choice })
      .hasAttribute("disabled"),
  );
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

    await decide(user, review, "Approve");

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
        mode: null,
      },
    ]);
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("keeps the focus in the review as Accept moves it on, so Tab reaches only the review's controls", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    const review = await reviewShowing("beta", "beta-w");

    await decide(user, review, "Approve");

    const next = await reviewShowing("gamma", "gamma-w");
    expect(next.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    await user.tab();
    expect(next.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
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
    const strip = await openNeedsApproval();
    await waitFor(() => {
      expect(queryNeedsApprovalRowButton(strip, "gamma", false)).toBeNull();
    });
    expect(needsApprovalRowButton(strip, "alpha", false)).toBeTruthy();
    expect(needsApprovalRowButton(strip, "beta", false)).toBeTruthy();
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("passes over the decided skill's competing changes, which the decision settled with it", async () => {
    const alpha = skillWaiting("alpha", [
      changeOn("alpha", "alpha-w1", minutesAgo(60)),
      changeOn("alpha", "alpha-w2", minutesAgo(30)),
    ]);
    const beta = skillWaiting("beta", [
      changeOn("beta", "beta-w", minutesAgo(90)),
    ]);
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    expect(within(review).getByText("1 of 2")).toBeTruthy();
    expect(within(review).getByText("2 changes need approval")).toBeTruthy();
    const accept = await waitFor(() => {
      const found = within(review).getByRole("button", {
        name: "Approve Scribe's",
      });
      if (found.hasAttribute("disabled")) throw new Error("Accept is off");
      return found;
    });

    await user.click(accept);

    await reviewShowing("beta", "beta-w");
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "alpha",
        base: "alpha-v1",
        replaced: ["alpha-w1", "alpha-w2"],
        result: { version: "alpha-w2" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("closes a review whose decision came too late, and never opens the change after it", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    // Another admin settled alpha first, which this window has not read yet.
    shell.skills = [{ ...alpha, waiting: [] }, beta];
    shell.onWrite = () => ({
      status: 409,
      body: { outcome: "stale", skillId: "alpha", version: "alpha-v1" },
    });
    const releaseDeleted = shell.hold("deleted");

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(needsApprovalNames()).toEqual(["beta"]);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    releaseDeleted();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await findNotice(CHANGED);
    expect(shell.writes()).toHaveLength(1);
  });

  it("keeps the review on its change, counted as before, while its own decision is on its way", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    const releaseList = shell.hold("list");

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(needsApprovalNames()).toEqual(["beta", "gamma"]);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(decisionsAreOff(review)).toBe(true);
    releaseList();
    const next = await reviewShowing("beta", "beta-w");
    expect(within(next).getByText("1 of 2")).toBeTruthy();
  });

  it("moves to the change after it in the list as read again, not to one another admin settled meanwhile", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    // Another admin settled beta, which this window has not read yet.
    shell.skills = [alpha, { ...beta, waiting: [] }, gamma];

    await decide(user, review, "Approve");

    const next = await reviewShowing("gamma", "gamma-w");
    expect(
      within(next).queryByRole("button", { name: "Previous change" }),
    ).toBeNull();
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("holds a review opened from a chat card on its change until Deleted is read, then moves it on", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    const releaseDeleted = shell.hold("deleted");
    const { harness } = mountSkillsPage(shell, "team", "admin");
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "alpha",
        opens: { kind: "review", version: "alpha-w" },
      }),
    );
    const review = await reviewShowing("alpha", "alpha-w");
    const user = userEvent.setup();

    await decide(user, review, "Approve");

    await waitFor(() => {
      const list = harness.queryClient.getQueryData<SkillListAnswer>(
        skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      );
      expect(
        list?.skills.find((skill) => skill.skillId === "alpha")?.waiting,
      ).toEqual([]);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    expect(decisionsAreOff(review)).toBe(true);
    releaseDeleted();
    await reviewShowing("beta", "beta-w");
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("closes a decided review rather than step on when Skills cannot be read again", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    // Another admin settled beta, which this window has not read yet.
    shell.skills = [alpha, { ...beta, waiting: [] }, gamma];
    shell.failing.set("list", { kind: "no_response" });

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shell.writes()).toHaveLength(1);
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("holds a card's review while its reads are on their way, then closes it on the page's failed read", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "alpha",
        opens: { kind: "review", version: "alpha-w" },
      }),
    );
    const review = await reviewShowing("alpha", "alpha-w");
    const user = userEvent.setup();
    const releaseList = shell.hold("list");
    shell.failing.set("list", { kind: "no_response" });

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(shell.writes()).toHaveLength(1);
    });
    expect(screen.getByRole("dialog", { name: "alpha" })).toBeTruthy();
    expect(decisionsAreOff(review)).toBe(true);
    releaseList();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("stays closed when the person closes it before its decision is answered", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReviewAt(user, 0);
    await reviewShowing("alpha", "alpha-w");
    const answer = shell.hold("write");
    await decide(user, review, "Approve");
    await user.click(within(review).getByRole("button", { name: "Close" }));

    answer();

    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(shell.writes()).toHaveLength(1);
    expect(noticeIsShown(CHANGED)).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("steps nowhere while its decision is on its way, with the keyboard kept on the arrow, and then moves on", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    const review = await reviewShowing("beta", "beta-w");
    const answer = shell.hold("write");
    await decide(user, review, "Approve");
    const arrows = [
      stepButton(review, "Previous change"),
      stepButton(review, "Next change"),
    ];
    for (const arrow of arrows) {
      await waitFor(() =>
        expect(arrow.getAttribute("aria-disabled")).toBe("true"),
      );
      await user.click(arrow);
      expect(document.activeElement).toBe(arrow);
    }

    answer();

    const next = await reviewShowing("gamma", "gamma-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
    expect(
      stepButton(next, "Previous change").getAttribute("aria-disabled"),
    ).toBeNull();
  });

  describe("for changes made at the same moment", () => {
    it("closes after the one Needs approval lists last", async () => {
      const { alpha, beta } = sameMoment();
      mountSkillsPage(shellOf(beta, alpha), "team", "admin");
      const user = userEvent.setup();
      await openNeedsApproval();
      expect(needsApprovalNames()).toEqual(["alpha", "beta"]);
      const review = await openReviewAt(user, 1);
      await reviewShowing("beta", "beta-w");

      await decide(user, review, "Decline");

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(noticeIsShown(CHANGED)).toBe(false);
    });

    it("opens the one listed after it", async () => {
      const { alpha, beta } = sameMoment();
      mountSkillsPage(shellOf(beta, alpha), "team", "admin");
      const user = userEvent.setup();
      const review = await openReviewAt(user, 0);
      await reviewShowing("alpha", "alpha-w");

      await decide(user, review, "Decline");

      await reviewShowing("beta", "beta-w");
    });
  });
});

describe("the stepper in a review's header", () => {
  it("is not drawn when only one change waits", async () => {
    const alpha = skillWaiting("alpha", [
      changeOn("alpha", "alpha-w", minutesAgo(30)),
    ]);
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

  it("opens with the focus on the review itself, not on a Previous change that leads nowhere", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);

    const review = await reviewShowing("alpha", "alpha-w");

    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(review);
  });

  it("moves to the change before or after without deciding anything, and ends at the first and the last", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(
      stepButton(review, "Previous change").getAttribute("aria-disabled"),
    ).toBe("true");

    await user.click(stepButton(review, "Next change"));
    review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();

    await user.click(stepButton(review, "Next change"));
    review = await reviewShowing("gamma", "gamma-w");
    expect(within(review).getByText("3 of 3")).toBeTruthy();
    expect(
      stepButton(review, "Next change").getAttribute("aria-disabled"),
    ).toBe("true");

    await user.click(stepButton(review, "Previous change"));
    review = await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("keeps the focus on the arrow that reaches either end, and a further press steps nowhere", async () => {
    const { alpha, beta, gamma } = threeSkills();
    mountSkillsPage(shellOf(alpha, beta, gamma), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 1);
    let review = await reviewShowing("beta", "beta-w");
    const next = stepButton(review, "Next change");
    next.focus();

    await user.keyboard("{Enter}");
    review = await reviewShowing("gamma", "gamma-w");

    expect(within(review).getByText("3 of 3")).toBeTruthy();
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(next);
    await user.keyboard("{Enter}");
    expect(within(review).getByText("3 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(next);

    const previous = stepButton(review, "Previous change");
    previous.focus();
    await user.keyboard("{Enter}");
    await reviewShowing("beta", "beta-w");
    await user.keyboard("{Enter}");
    review = await reviewShowing("alpha", "alpha-w");

    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(previous);
    await user.keyboard("{Enter}");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(previous);
  });

  it("hands the focus to Close when a re-read leaves one change and the stepper goes", async () => {
    const { alpha, beta } = threeSkills();
    const shell = shellOf(alpha, beta);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    stepButton(review, "Next change").focus();
    shell.skills = [alpha, { ...beta, waiting: [] }];

    refocus();

    await waitFor(() => {
      expect(
        within(review).queryByRole("button", { name: "Next change" }),
      ).toBeNull();
    });
    expect(document.activeElement).toBe(
      within(review).getByRole("button", { name: "Close" }),
    );
  });

  it("follows the list as read again: a change another admin settled leaves the count, and Next skips it", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    shell.skills = [alpha, { ...beta, waiting: [] }, gamma];

    refocus();

    expect(await within(review).findByText("1 of 2")).toBeTruthy();
    await user.click(stepButton(review, "Next change"));
    const next = await reviewShowing("gamma", "gamma-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
  });

  it("follows the list as read again: a change that arrives is counted, and Previous goes to it", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const zeta = skillWaiting("zeta", [
      changeOn("zeta", "zeta-w", minutesAgo(5)),
    ]);
    const shell = shellOf(alpha, beta, gamma, zeta);
    shell.skills = [alpha, beta, gamma];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    shell.skills = [zeta, alpha, beta, gamma];

    refocus();

    expect(await within(review).findByText("2 of 4")).toBeTruthy();
    await user.click(stepButton(review, "Previous change"));
    const previous = await reviewShowing("zeta", "zeta-w");
    expect(within(previous).getByText("1 of 4")).toBeTruthy();
  });

  it("steps across the double-digit boundary from 9 of 10 to 10 of 10 and back while keeping focus on Next change at the end", async () => {
    const ten = Array.from({ length: 10 }, (_, index) => {
      const id = `skill-${String(index + 1).padStart(2, "0")}`;
      return skillWaiting(id, [changeOn(id, `${id}-w`, minutesAgo(index + 1))]);
    });
    mountSkillsPage(shellOf(...ten), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 8);

    const ninth = await reviewShowing("skill-09", "skill-09-w");
    expect(within(ninth).getByText("9 of 10")).toBeTruthy();

    await user.click(stepButton(ninth, "Next change"));
    const tenth = await reviewShowing("skill-10", "skill-10-w");
    expect(within(tenth).getByText("10 of 10")).toBeTruthy();
    const nextAtEnd = stepButton(tenth, "Next change");
    expect(nextAtEnd.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(nextAtEnd);

    await user.click(stepButton(tenth, "Previous change"));
    const back = await reviewShowing("skill-09", "skill-09-w");
    expect(within(back).getByText("9 of 10")).toBeTruthy();
  });
});

describe("a step to a change that is not drawn yet", () => {
  /** alpha's review on screen, with beta's text still being read. */
  async function withBetaHeld(user: UserEvent): Promise<{
    readonly shell: SkillStoreShell;
    readonly review: HTMLElement;
    readonly release: () => void;
  }> {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    const release = shell.holdVersion("beta-w");
    mountSkillsPage(shell, "team", "admin");
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");
    return { shell, review, release };
  }

  /** Approve and Decline are there to see and take no press. */
  async function expectNothingDecides(
    user: UserEvent,
    review: HTMLElement,
    shell: SkillStoreShell,
    writes: number,
  ): Promise<void> {
    for (const name of ["Approve", "Decline"] as const) {
      const button = within(review).getByRole("button", { name });
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.click(button);
    }
    expect(shell.writes()).toHaveLength(writes);
  }

  it("keeps the change on screen, with its name, text and place, until the next is drawn, and then changes them all", async () => {
    const user = userEvent.setup();
    const { shell, review, release } = await withBetaHeld(user);
    const next = stepButton(review, "Next change");

    await user.click(next);

    expect(
      await within(review).findByText("Loading the next change"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "alpha" })).toBe(review);
    expect(within(review).getByText("alpha-w")).toBeTruthy();
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(next);
    await expectNothingDecides(user, review, shell, 0);

    release();

    await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("2 of 3")).toBeTruthy();
    expect(within(review).queryByText("alpha-w")).toBeNull();
  });

  it("goes on from the coming change on a second press, past one that was not ready", async () => {
    const user = userEvent.setup();
    const { review } = await withBetaHeld(user);
    const next = stepButton(review, "Next change");

    await user.click(next);
    expect(within(review).getByText("1 of 3")).toBeTruthy();
    await user.click(next);

    await reviewShowing("gamma", "gamma-w");
    expect(within(review).getByText("3 of 3")).toBeTruthy();
  });

  it("waits the same way for the next after a decision", async () => {
    const user = userEvent.setup();
    const { shell, review, release } = await withBetaHeld(user);

    await decide(user, review, "Approve");

    await waitFor(() => {
      expect(needsApprovalNames()).toEqual(["beta", "gamma"]);
    });
    expect(
      await within(review).findByText("Loading the next change"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "alpha" })).toBe(review);
    expect(within(review).getByText("alpha-w")).toBeTruthy();
    await expectNothingDecides(user, review, shell, 1);

    release();

    await reviewShowing("beta", "beta-w");
    expect(within(review).getByText("1 of 2")).toBeTruthy();
  });

  it("puts a change that cannot be read in the place of the one before, with Retry", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    shell.failingVersions.set("beta-w", { kind: "no_response" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    const review = await reviewShowing("alpha", "alpha-w");

    await user.click(stepButton(review, "Next change"));

    expect(await screen.findByRole("dialog", { name: "beta" })).toBe(review);
    expect(
      await within(review).findByRole("button", { name: "Retry" }),
    ).toBeTruthy();
    expect(within(review).getByText("2 of 3")).toBeTruthy();
    expect(within(review).queryByText("alpha-w")).toBeNull();
  });

  it("has the changes before and after the one on screen read ahead of a press", async () => {
    const { alpha, beta, gamma } = threeSkills();
    const shell = shellOf(alpha, beta, gamma);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await openReviewAt(user, 1);
    await reviewShowing("beta", "beta-w");

    await waitFor(() => {
      expect(shell.callsTo("version").map(({ body }) => body.version)).toEqual(
        expect.arrayContaining(["alpha-w", "gamma-w"]),
      );
    });
  });
});

describe("the order a review steps through", () => {
  /** Three that wait, "other" between two notes by how long, and on a task of its own. */
  function notesAndOther(): SkillStoreShell {
    const waitingSince = (skillId: string, minutes: number): ListedSkill =>
      skillWaiting(skillId, [
        changeOn(skillId, `${skillId}-w`, minutesAgo(minutes)),
      ]);
    const other = waitingSince("other", 60);
    if (other.inUse === null) throw new Error("other is in use");
    return shellOf(
      waitingSince("note-a", 30),
      { ...other, inUse: { ...other.inUse, places: [RELEASE_TASK] } },
      waitingSince("note-b", 90),
    );
  }

  async function open(
    user: UserEvent,
    table: HTMLElement,
    skillId: string,
  ): Promise<HTMLElement> {
    await user.click(needsApprovalRowButton(table, skillId, false));
    return reviewShowing(skillId, `${skillId}-w`);
  }

  async function sortByWhen(
    user: UserEvent,
    table: HTMLElement,
  ): Promise<void> {
    await user.click(within(table).getByRole("button", { name: "When" }));
  }

  it.each<{
    readonly table: string;
    readonly arrange: (user: UserEvent, table: HTMLElement) => Promise<void>;
    readonly opened: string;
    readonly place: string;
    readonly arrow: "Previous change" | "Next change";
    readonly beside: string;
  }>([
    {
      table: "sorted",
      arrange: sortByWhen,
      opened: "other",
      place: "2 of 3",
      arrow: "Previous change",
      beside: "note-b",
    },
    {
      table: "searched",
      arrange: (user) =>
        user.type(
          screen.getByRole("searchbox", { name: "Search changes" }),
          "note",
        ),
      opened: "note-b",
      place: "2 of 2",
      arrow: "Previous change",
      beside: "note-a",
    },
    {
      table: "filtered",
      arrange: async (user) => {
        await user.click(box(await openFilter(user), "All of Acme"));
        await user.keyboard("{Escape}");
      },
      opened: "note-b",
      place: "2 of 2",
      arrow: "Previous change",
      beside: "note-a",
    },
    {
      table: "grouped",
      arrange: (user) => groupBy(user, "Who gets it"),
      opened: "note-b",
      place: "2 of 3",
      arrow: "Next change",
      beside: "other",
    },
  ])(
    "is that of the $table table it was opened from",
    async ({ arrange, opened, place, arrow, beside }) => {
      mountSkillsPage(notesAndOther(), "team", "admin");
      const user = userEvent.setup();
      const table = await openNeedsApproval();
      await arrange(user, table);
      await waitFor(() => {
        expect(queryNeedsApprovalRowButton(table, opened, false)).toBeTruthy();
      });

      const review = await open(user, table, opened);

      expect(within(review).getByText(place)).toBeTruthy();
      await user.click(stepButton(review, arrow));
      await reviewShowing(beside, `${beside}-w`);
    },
  );

  it("is that table's also for the step after a decision", async () => {
    mountSkillsPage(notesAndOther(), "team", "admin");
    const user = userEvent.setup();
    const table = await openNeedsApproval();
    await sortByWhen(user, table);
    const review = await open(user, table, "other");

    await decide(user, review, "Approve");

    const next = await reviewShowing("note-a", "note-a-w");
    expect(within(next).getByText("2 of 2")).toBeTruthy();
  });

  it("counts a change that arrives meanwhile, where the table was opened from as it is", async () => {
    const shell = notesAndOther();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const table = await openNeedsApproval();
    const review = await open(user, table, "note-a");
    expect(within(review).getByText("1 of 3")).toBeTruthy();

    shell.skills = [
      ...shell.skills,
      skillWaiting("later", [changeOn("later", "later-w", minutesAgo(1))]),
    ];
    refocus();

    expect(await within(review).findByText("2 of 4")).toBeTruthy();
  });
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
