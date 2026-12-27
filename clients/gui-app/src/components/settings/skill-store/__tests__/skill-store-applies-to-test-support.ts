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
  environmentRow,
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  taskBotRow,
  taskRow,
  whoChoice,
  type ListedSkill,
  type Place,
  type PlaceRow,
} from "./skill-store-test-support";

export const TYPING_PAUSE_MS = 200;

/** What a task or bot this person cannot open says of itself. */
export const CANNOT_OPEN = "You can't open it";

/** What a ticked task says beside its name: its bots have the skill through it. */
export const WHOLE_TASK = "Whole task";

export const ROADMAP = {
  kind: "factory",
  taskId: "task-roadmap",
  name: "Roadmap",
} satisfies Place;

export const PLANNER = {
  kind: "bot",
  taskId: "task-roadmap",
  taskName: "Roadmap",
  chatId: "chat-planner",
  name: "Planner",
} satisfies Place;

export const REVIEW_BOT = {
  kind: "bot",
  taskId: "task-review",
  taskName: "Code review",
  chatId: "chat-review",
  name: "Review bot",
} satisfies Place;

export const RELEASE_BOT = {
  kind: "bot",
  taskId: "task-release",
  taskName: "Release 2.1",
  chatId: "chat-release",
  name: "Release bot",
} satisfies Place;

export function setupUser(): UserEvent {
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

/** A bot's row in the team's search, with its task by name. */
export function acmeBotRow(bot: typeof PLANNER): PlaceRow {
  return taskBotRow({
    taskId: bot.taskId,
    taskName: bot.taskName,
    chatId: bot.chatId,
    name: bot.name,
    appearance: null,
    environment: ACME_PLACE,
  });
}

/** The search's answer: each of the team's tasks with its bot, and one task of Personal's. */
export function teamPlaces(): PlaceRow[] {
  return [
    environmentRow(ACME_PLACE),
    environmentRow(PERSONAL_PLACE),
    taskRow(ROADMAP.taskId, ROADMAP.name, ACME_PLACE),
    acmeBotRow(PLANNER),
    taskRow(RELEASE_BOT.taskId, RELEASE_BOT.taskName, ACME_PLACE),
    acmeBotRow(RELEASE_BOT),
    taskRow(REVIEW_BOT.taskId, REVIEW_BOT.taskName, ACME_PLACE),
    acmeBotRow(REVIEW_BOT),
    taskRow("task-journal", "Journal", PERSONAL_PLACE),
  ];
}

/** Every row of {@link teamPlaces} as the team's picker lists them, none ticked. */
export const EVERY_ROW = [
  "[ ] Roadmap",
  "[ ] Planner",
  "[ ] Release 2.1",
  "[ ] Release bot",
  "[ ] Code review",
  "[ ] Review bot",
];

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

/** The values of the choices the picker offers, from the top down. */
export function choicesOf(panel: HTMLElement): readonly (string | null)[] {
  return within(panel)
    .getAllByRole("radio")
    .map((radio) => radio.getAttribute("value"));
}

/** The values of the choices that are picked. */
export function pickedChoices(panel: HTMLElement): readonly (string | null)[] {
  return within(panel)
    .getAllByRole("radio", { checked: true })
    .map((radio) => radio.getAttribute("value"));
}

/**
 * The tasks and bots under `inside` from the top down, each by its box, ticked
 * or not, and "locked" where it cannot be pressed; a task that is only named
 * over its bots by that name.
 */
export function rowsIn(inside: HTMLElement): readonly string[] {
  return within(inside)
    .queryAllByRole("listitem")
    .map((row) => {
      const box = within(row).queryByRole("checkbox");
      if (box === null) return row.textContent;
      const tick = box.getAttribute("aria-checked") === "true" ? "[x]" : "[ ]";
      const locked = box.hasAttribute("disabled") ? ", locked" : "";
      return `${tick} ${box.getAttribute("aria-label")}${locked}`;
    });
}

/** The count of what was picked, beside Apply. */
export function chosenCount(panel: HTMLElement): string {
  return within(panel).getByText(/^\d+ chosen$/).textContent;
}

/** The panel's line saying who loses the skill; null where it has none. */
export function lossLine(panel: HTMLElement): string | null {
  return (
    within(panel).queryByText(/ lose it\.|loses it\.|^Removed from /)
      ?.textContent ?? null
  );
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

/** An admin's picker of the team's skill `notes`, opened where its button says `reach`. */
export async function openPicker(
  shell: SkillStoreShell,
  reach: string,
): Promise<{ readonly user: UserEvent; readonly panel: HTMLElement }> {
  mountSkillsPage(shell, "team", "admin");
  const user = setupUser();
  const panel = await openSkillAndPanel(user, "notes", reach);
  return { user, panel };
}

/** Picks "only some tasks and bots", and waits for the list. */
export async function pickOnly(
  user: UserEvent,
  panel: HTMLElement,
): Promise<void> {
  await user.click(whoChoice(panel, "only"));
  await within(panel).findByRole("checkbox", { name: "Roadmap" });
}

/** Presses the box of the task or bot `name`, once it is listed. */
export async function press(
  user: UserEvent,
  panel: HTMLElement,
  name: string,
): Promise<void> {
  await user.click(await within(panel).findByRole("checkbox", { name }));
}

export function applyButton(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole("button", { name: "Apply" });
}

/** The Roadmap task and its bot, as the list holds them together. */
export function roadmapRows(panel: HTMLElement): readonly string[] {
  return rowsIn(within(panel).getByRole("list", { name: ROADMAP.name }));
}
