import { screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import {
  SkillStoreShell,
  historyVersion,
  listedSkill,
  minutesAgo,
  needsApprovalRowButtons,
  waitingChange,
  type ListedSkill,
  type WaitingChange,
  openNeedsApproval,
} from "./skill-store-test-support";

export const TEN_MINUTES_AGO = minutesAgo(10);

export function notes(fields: Partial<ListedSkill>): ListedSkill {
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
    ...fields,
  });
}

export function shellWith(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.addVersion("v1", { "SKILL.md": "old line\n" }, {});
  for (const change of skill.waiting) {
    shell.addVersion(
      change.version,
      { "SKILL.md": "new line\n" },
      { name: change.name },
    );
  }
  shell.histories.set("notes", [historyVersion({ version: "v1" })]);
  return shell;
}

export const CHANGE: WaitingChange = waitingChange({
  version: "w1",
  name: "notes",
});

export async function openSkill(user: UserEvent): Promise<HTMLElement> {
  // The tab panel also reads “Skills” until its count arrives.
  const list = await screen.findByLabelText("Skills", {
    selector: "[aria-label]",
  });
  await user.click(
    within(list).getByRole("button", {
      name: /^(?:A change is waiting\.\s*)?notes/,
    }),
  );
  return screen.findByRole("dialog");
}

export async function openReview(user: UserEvent): Promise<HTMLElement> {
  const approval = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(approval, false)[0]);
  const review = await screen.findByRole("dialog");
  await waitFor(() => {
    expect(
      within(review)
        .getByRole("button", { name: "Approve" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  return review;
}
