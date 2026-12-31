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

/** Skills on the environment, everyone, a task and bots, newest first as listed here. */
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
    .filter((button) => button.dataset.slot === "row-opener")
    .flatMap(({ textContent }) =>
      WORLD_NAMES.filter((name) => textContent.startsWith(name)),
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

/** "Filter", which says how many ticks are on. */
export function filterButton(): HTMLElement {
  return screen.getByRole("button", { name: /^Filter(?:, \d+ on)?$/ });
}

export async function openFilter(user: UserEvent): Promise<HTMLElement> {
  await user.click(filterButton());
  return screen.findByRole("dialog", { name: "Filter" });
}

/** The ticks as they stand under the search, a chip each. */
export function chips(): string[] {
  const list = screen.queryByRole("list", { name: "Filters on" });
  if (list === null) return [];
  return within(list)
    .getAllByRole("listitem")
    .map((chip) => chip.textContent);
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
  choice:
    | "None"
    | "Who gets it"
    | "Inherited from"
    | "Source"
    | "Mode"
    | "On or off",
): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

const SORT_BY = "Sort by";

function sortByButton(): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^${SORT_BY}`) });
}

/** What "Sort by" says the table is sorted by. */
export function sortedBy(): string {
  return sortByButton().textContent.replace(SORT_BY, "");
}

export async function sortBy(user: UserEvent, choice: string): Promise<void> {
  await user.click(sortByButton());
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

/** What "Sort by" offers, in its order; its menu is closed again. */
export async function sortsOffered(user: UserEvent): Promise<string[]> {
  await user.click(sortByButton());
  const offered = await screen.findAllByRole("menuitemradio");
  const words = offered.map((item) => item.textContent);
  await user.keyboard("{Escape}");
  return words;
}

/** A heading over rows, by what it starts with. */
export function heading(label: string): HTMLElement {
  return within(table()).getByRole("button", { name: startingWith(label) });
}

export function searchBox(): HTMLElement {
  return screen.getByRole("searchbox", { name: "Search skills" });
}
