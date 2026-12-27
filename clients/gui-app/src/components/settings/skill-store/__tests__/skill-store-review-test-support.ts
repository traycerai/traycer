import {
  SkillStoreShell,
  byBot,
  listedSkill,
  minutesAgo,
  needsApprovalRowButtons,
  waitingChange,
  type ListedSkill,
  type WaitingChange,
  openNeedsApproval,
} from "./skill-store-test-support";
import { expect } from "vitest";
import { type UserEvent } from "@testing-library/user-event";
import { screen, waitFor, within } from "@testing-library/react";

export const TEN_MINUTES_AGO = minutesAgo(10);

export function skillWith(
  waiting: readonly WaitingChange[],
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: "v1",
    inUse: {
      version: "v1",
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: TEN_MINUTES_AGO,
    },
    waiting,
    ...fields,
  });
}

export const CHANGE = waitingChange({
  version: "w1",
  name: "notes",
  reason: "Tightened the steps.",
  by: byBot("Scribe"),
});

export function shellWaiting(
  waiting: readonly WaitingChange[],
  fields: Partial<ListedSkill>,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skillWith(waiting, fields)];
  shell.addVersion(
    "v1",
    { "SKILL.md": "old line\n", "same.txt": "unchanged\n" },
    {},
  );
  for (const change of waiting) {
    shell.addVersion(
      change.version,
      { "SKILL.md": "new line\n", "same.txt": "unchanged\n" },
      { name: change.name, gone: change.gone },
    );
  }
  return shell;
}

export async function openReview(user: UserEvent): Promise<HTMLElement> {
  // The skill with the newest change is on top of Needs approval.
  const strip = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(strip, false)[0]);
  return screen.findByRole("dialog");
}

/** Both decisions can be pressed: neither is off, nor waits for the next review. */
export function expectDecidable(review: HTMLElement): Promise<void> {
  return waitFor(() => {
    for (const name of ["Approve", "Decline"]) {
      const button = within(review).getByRole("button", { name });
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.hasAttribute("aria-disabled")).toBe(false);
    }
  });
}
