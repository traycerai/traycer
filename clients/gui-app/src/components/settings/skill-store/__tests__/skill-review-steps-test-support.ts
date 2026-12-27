import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { armSkillReviewOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import {
  ENVIRONMENT_ID,
  PICKER_NAME,
  SkillStoreShell,
  answered,
  listedSkill,
  labeledModeSelectOf,
  minutesAgo,
  modeValue,
  needsApprovalRowButtons,
  said,
  waitingChange,
  whoGetsItButtonName,
  type ListedSkill,
  type WaitingChange,
  openNeedsApproval,
} from "./skill-store-test-support";

/** A supervised skill, so the change waiting on it is all a review has to say. */
export function skillWaiting(
  skillId: string,
  waiting: readonly WaitingChange[],
): ListedSkill {
  return listedSkill({ skillId, mode: "supervised", waiting });
}

/** A change made at `at`; its reason is its version, which names the change a review shows. */
export function changeOn(
  skillId: string,
  version: string,
  at: number,
): WaitingChange {
  return waitingChange({ version, name: skillId, reason: version, at });
}

/** Three skills with one change each, in Needs approval's order: alpha's is the newest. */
export function threeSkills(): {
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

/**
 * A store whose decision settles every change waiting on the skill, as the
 * real one does. A new skill it accepts is in use afterwards.
 */
export function shellOf(...skills: ListedSkill[]): SkillStoreShell {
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
export async function openReviewAt(
  user: UserEvent,
  index: number,
): Promise<HTMLElement> {
  const strip = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(strip, false)[index]);
  return screen.findByRole("dialog");
}

/** The open review, once it shows this change of this skill. */
export async function reviewShowing(
  skillId: string,
  version: string,
): Promise<HTMLElement> {
  const review = await screen.findByRole("dialog", { name: skillId });
  await within(review).findByText(version);
  return review;
}

/** A chat's card asks for this change. */
export function askFor(skillId: string, version: string): void {
  act(() =>
    armSkillReviewOpenIntent({
      environmentId: ENVIRONMENT_ID,
      skillId,
      opens: { kind: "review", version },
    }),
  );
}

/** The skills on Needs approval's rows, in order, also while a review hides the page behind it. */
export function needsApprovalNames(): string[] {
  return needsApprovalRowButtons(
    screen.getByRole("table", { name: "Needs approval", hidden: true }),
    true,
  ).map(said);
}

export async function decide(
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

export function stepButton(
  review: HTMLElement,
  name: "Previous change" | "Next change",
): HTMLElement {
  return within(review).getByRole("button", { name });
}

export function refocus(): void {
  fireEvent(window, new Event("focus"));
}

/** The button in the review of a new skill that says who gets it. */
export function whoGetsIt(review: HTMLElement): Promise<HTMLElement> {
  return within(review).findByRole("button", { name: whoGetsItButtonName() });
}

export async function openPicker(
  user: UserEvent,
  review: HTMLElement,
): Promise<HTMLElement> {
  await user.click(await whoGetsIt(review));
  return screen.findByRole("dialog", { name: PICKER_NAME });
}

export function applyButton(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole("button", { name: "Apply" });
}

/** A skill nobody has shared or used: its review is a new skill's. */
export function newSkill(
  skillId: string,
  waiting: readonly WaitingChange[],
): ListedSkill {
  return { ...skillWaiting(skillId, waiting), shared: null, inUse: null };
}

export function newSkillWaiting(skillId: string, minutes: number): ListedSkill {
  return newSkill(skillId, [
    changeOn(skillId, `${skillId}-w`, minutesAgo(minutes)),
  ]);
}

/** The review of a new skill, once it shows its "Mode" choice. */
export async function newSkillReviewShowing(
  skillId: string,
): Promise<HTMLElement> {
  const review = await screen.findByRole("dialog", { name: skillId });
  await within(review).findByRole("combobox", { name: "Mode" });
  return review;
}

/** Which setting a new skill's "Mode" dropdown currently shows. */
export function onceAccepted(review: HTMLElement): string {
  return modeValue(labeledModeSelectOf(review, "Mode"));
}
