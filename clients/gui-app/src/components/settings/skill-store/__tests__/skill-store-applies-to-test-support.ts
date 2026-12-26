import { screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { vi } from "vitest";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PICKER_NAME,
  PERSONAL_PLACE,
  SkillStoreShell,
  appliesToButton,
  botRow,
  environmentRow,
  findListRow,
  listedSkill,
  minutesAgo,
  taskRow,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

export const TYPING_PAUSE_MS = 200;

export const REVIEW_BOT = {
  kind: "bot",
  taskId: "task-review",
  chatId: "chat-review",
  name: "Review bot",
} satisfies Place;

export function setupUser(): UserEvent {
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

function teamPlaces() {
  return [
    environmentRow(ACME_PLACE),
    environmentRow(PERSONAL_PLACE),
    taskRow("task-roadmap", "Roadmap", ACME_PLACE),
    botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    botRow("task-review", "chat-review", "Review bot", ACME_PLACE),
    taskRow("task-journal", "Journal", PERSONAL_PLACE),
  ];
}

export function teamSkill(
  fields: Partial<ListedSkill> & { readonly skillId: string },
): ListedSkill {
  return listedSkill({
    owner: { kind: "team", name: "Acme", environmentId: ENVIRONMENT_ID },
    ...fields,
  });
}

export function shellWithSkill(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.places = teamPlaces();
  if (skill.inUse !== null) {
    shell.addVersion(
      skill.inUse.version,
      {
        "SKILL.md": `---\nname: ${skill.inUse.name}\ndescription: Notes.\n---\n`,
      },
      { name: skill.inUse.name },
    );
  }
  return shell;
}

export async function openSkillAndPanel(
  user: UserEvent,
  skillName: string,
  reachText: string,
): Promise<HTMLElement> {
  await user.click(await findListRow(skillName));
  const dialog = await screen.findByRole("dialog", { name: skillName });
  await user.click(appliesToButton(dialog, reachText));
  return screen.findByRole("dialog", { name: PICKER_NAME });
}

/** The panel's tasks and bots from the top down, each with its box; a task that is only named over its bots without one. */
export function rowsIn(panel: HTMLElement): readonly string[] {
  return within(panel)
    .queryAllByRole("listitem")
    .map((row) => {
      const box = within(row).queryByRole("checkbox");
      if (box === null) return row.textContent;
      const ticked = box.getAttribute("aria-checked") === "true";
      return `${ticked ? "[x]" : "[ ]"} ${row.textContent}`;
    });
}

/** What scrolls in the panel: the element around its lists. */
export function paneOf(panel: HTMLElement): HTMLElement {
  const pane = within(panel).getAllByRole("list")[0].parentElement;
  if (pane === null) throw new Error("the list scrolls in nothing");
  return pane;
}

export function skillAppliedTo(places: readonly Place[]): ListedSkill {
  return teamSkill({
    skillId: "notes",
    inUse: {
      version: "notes-v1",
      name: "notes",
      description: null,
      places: [...places],
      changedAt: minutesAgo(10),
    },
  });
}
