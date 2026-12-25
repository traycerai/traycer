import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import {
  EVERYWHERE,
  HOTFIX_BOT,
  RELEASE_BOT,
  RELEASE_TASK,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillWithCopy,
} from "./skill-list-world";
import {
  SkillStoreShell,
  minutesAgo,
  mountSkillsPage,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

export const releaseBot: Place = { ...RELEASE_BOT, taskName: "Release 2.1" };

export const hotfixBot: Place = { ...HOTFIX_BOT, taskName: "Hotfix" };

export function skill(
  name: string,
  places: readonly Place[],
  minutes: number,
): ListedSkill {
  return skillWithCopy(TEAM_OWNER, name, {
    places,
    changedAt: minutesAgo(minutes),
  });
}

/** Skills on the environment, Everywhere, a task and bots, newest first as listed here. */
export function world(): ListedSkill[] {
  return [
    skill("gamma", [WHOLE_ENVIRONMENT], 5),
    {
      ...skill("alpha", [RELEASE_TASK], 10),
      source: { kind: "repo", label: "acme/skills", home: "git" },
    },
    skill("delta", [releaseBot], 15),
    skill("beta", [EVERYWHERE], 20),
    skill("epsilon", [hotfixBot], 25),
  ];
}

export const WORLD_NAMES = ["gamma", "alpha", "delta", "beta", "epsilon"];

export function mountWorld(): UserEvent {
  const shell = new SkillStoreShell();
  shell.skills = world();
  mountSkillsPage(shell, "team", "admin");
  return userEvent.setup();
}

export function table(): HTMLElement {
  return screen.getByRole("table", { name: "Skills" });
}

/** The world's skills on screen, top to bottom. */
export function rowNames(): string[] {
  return within(table())
    .getAllByRole("button")
    .flatMap((button) =>
      WORLD_NAMES.filter((name) => button.textContent.startsWith(name)),
    );
}

/** The rows on screen once they are `names`, in any order: the table follows the search a moment later. */
export async function showsRows(...names: readonly string[]): Promise<void> {
  await waitFor(() => {
    expect(rowNames().toSorted()).toEqual(names.toSorted());
  });
}

export async function showsRowsInOrder(
  ...names: readonly string[]
): Promise<void> {
  await waitFor(() => {
    expect(rowNames()).toEqual(names);
  });
}

export function columnHead(name: string): HTMLElement {
  return within(table()).getByRole("button", { name });
}

export function sortOf(name: string): string | null {
  const head = columnHead(name).closest('[role="columnheader"]');
  if (head === null) throw new Error(`no column ${name}`);
  return head.getAttribute("aria-sort");
}

/** The columns with a filter; a bot's table has "Inherited from" for "Who gets it". */
type FilteredColumn = "Who gets it" | "Inherited from" | "Source";

export function funnel(column: FilteredColumn): HTMLElement {
  return screen.getByRole("button", { name: `Filter ${column}` });
}

export async function openFilter(
  user: UserEvent,
  column: FilteredColumn,
): Promise<HTMLElement> {
  await user.click(funnel(column));
  return screen.findByRole("dialog", { name: `Filter ${column}` });
}

export function startingWith(label: string): RegExp {
  return new RegExp(`^${label.replaceAll(".", "\\.")}`);
}

/** The box of a filter's value, by what it starts with. */
export function box(filter: HTMLElement, label: string): HTMLElement {
  return within(filter).getByRole("checkbox", { name: startingWith(label) });
}

export function ticked(filter: HTMLElement, label: string): string | null {
  return box(filter, label).getAttribute("aria-checked");
}

export async function groupBy(
  user: UserEvent,
  choice: "None" | "Who gets it" | "Inherited from" | "Source",
): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

/** A heading over rows, by what it starts with. */
export function heading(label: string): HTMLElement {
  return within(table()).getByRole("button", { name: startingWith(label) });
}

export function searchBox(): HTMLElement {
  return screen.getByRole("searchbox", { name: "Search skills" });
}
