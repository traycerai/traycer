import { screen, within } from "@testing-library/react";
import { writableRepository } from "./skill-repository-world";
import { type UserEvent } from "@testing-library/user-event";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import {
  ACME_PLACE,
  PICKER_NAME,
  SkillStoreShell,
  botRow,
  environmentRow,
  listedSkill,
  modeTooltipTriggerOf,
  mountSkillsPage,
  openSourcesTab,
  tooltipOf,
  type ListedSkill,
  type MountedSkillsPage,
  type RepositoryRow,
} from "./skill-store-test-support";

// What the Sources tab's controls are called, and the few sentences a case
// looks for. A change of words changes these lines and no case.
export const AGENTS_SWITCH = "Agents can add and edit skills";
export const AGENTS_OFF_LINE =
  "Agents can use skills, but not add or edit them.";
export const STILL_ARRIVE = "Updates from GitHub still arrive.";
export const NEW_FROM_AGENTS = "How new skills from agents start";
export const NEW_FROM_TRAYCER = "What becomes of new skills from Traycer";
export const newFrom = (repository: string): string =>
  `What becomes of new skills from ${repository}`;
export const moreFor = (repository: string): string => `More for ${repository}`;
export const FOLDER = "Folder for new skills";
export const PROPOSING = "Auto-update, agents open PRs";
export const TRAYCER_SOURCE = "Traycer built-in";
export const OFF_UNTIL = "Off until you turn it on";
export const NO_NEW_ARRIVE = "It doesn't arrive by itself.";

export const ADMINS_ONLY = "Only admins and editors change this.";
export const NO_ANSWER: SkillsRequestResult = { kind: "no_response" };
/** The store's refusal of somebody who is no admin any more. */
export const REFUSED: SkillsRequestResult = {
  kind: "answered",
  status: 403,
  text: JSON.stringify({ code: "skill_reviewer_only" }),
};
export const UNREACHABLE = "Couldn't reach Traycer. Try again in a moment.";

/** Calls that change nothing about a skill or a setting: the reads, and the seen moment. */
const READS: ReadonlySet<SkillsRoute> = new Set<SkillsRoute>([
  "list",
  "deleted",
  "history",
  "version",
  "files",
  "traycer-files",
  "log",
  "places",
  "seen",
  "repository/list",
  "repository/scan",
]);

/** What the page asked the server to change, by route, in order. */
export function changesAsked(shell: SkillStoreShell): SkillsRoute[] {
  return shell.calls
    .map(({ route }) => route)
    .filter((route) => !READS.has(route));
}

/** What each `settings` call asked to change, in order. */
export function settingsSent(shell: SkillStoreShell): unknown[] {
  return shell.callsTo("settings").map(({ body }) => body.change);
}

/** The press each `settings` call was sent under, in order. */
export function pressesSent(shell: SkillStoreShell): unknown[] {
  return shell.callsTo("settings").map(({ body }) => body.press);
}

export async function openSources(
  shell: SkillStoreShell,
  role: "admin" | "editor" | "viewer",
): Promise<MountedSkillsPage> {
  const page = mountSkillsPage(shell, "team", role);
  await openSourcesTab();
  return page;
}

export function sourcesTable(): HTMLElement {
  return screen.getByRole("table", { name: "Sources" });
}

/** The table's rows under its titles, top to bottom. */
function sourceRows(): HTMLElement[] {
  const [, ...rows] = within(sourcesTable()).getAllByRole("row");
  return rows;
}

/** The names of the table's rows, top to bottom. */
export function sourceNames(): string[] {
  return sourceRows()
    .map((row) => within(row).getAllByRole("cell")[0].firstElementChild)
    .map((mark) => mark?.nextElementSibling?.textContent ?? "");
}

/** The row of the source called `name`. */
export function sourceRow(name: string): HTMLElement {
  const at = sourceNames().indexOf(name);
  if (at === -1) throw new Error(`No source is called ${name}.`);
  return sourceRows()[at];
}

/** Under the switch: how agents' new skills start, or what still arrives while they add none. */
export function underSwitch(): HTMLElement {
  const over = agentsSwitch().closest("div")?.parentElement ?? null;
  const under = over?.lastElementChild;
  if (!(under instanceof HTMLElement) || under.contains(agentsSwitch()))
    throw new Error("Nothing stands under the switch.");
  return under;
}

/** Drawn, and said to a screen reader: not the one of two sentences that waits. */
export function isDrawn(element: HTMLElement): boolean {
  return element.closest('[aria-hidden="true"]') === null;
}

export function agentsSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: AGENTS_SWITCH });
}

export function picker(name: string): HTMLElement {
  return screen.getByRole("combobox", { name });
}

export function queryPicker(name: string): HTMLElement | null {
  return screen.queryByRole("combobox", { name });
}

/** A spinner is in it: its frames are the only braille dots on the page. */
export function isSpinning(element: HTMLElement): boolean {
  return element.textContent.includes("⠋");
}

export function isOn(control: HTMLElement): boolean {
  return control.getAttribute("aria-checked") === "true";
}

export function isDisabled(control: HTMLElement): boolean {
  return control.hasAttribute("disabled");
}

/** An option of the open picker by the start of its words. */
function optionCalled(label: string): HTMLElement {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return within(screen.getByRole("listbox")).getByRole("option", {
    name: new RegExp(`^${escaped}(?!, agents)`),
  });
}

export async function pick(
  user: UserEvent,
  name: string,
  label: string,
): Promise<void> {
  await user.click(picker(name));
  await user.click(optionCalled(label));
}

export interface Offered {
  /** Its words and the line under them, run together. */
  readonly words: string;
  readonly off: boolean;
}

/** What a picker offers, top to bottom, closed again. */
export async function offered(
  user: UserEvent,
  name: string,
): Promise<Offered[]> {
  await user.click(picker(name));
  const options = within(screen.getByRole("listbox"))
    .getAllByRole("option")
    .map((option) => ({
      words: option.textContent,
      off: option.getAttribute("aria-disabled") === "true",
    }));
  await user.keyboard("{Escape}");
  return options;
}

/** What hovering a control that is off says. */
export async function onHover(control: HTMLElement): Promise<string> {
  const trigger = modeTooltipTriggerOf(control);
  if (trigger === null) throw new Error("Nothing is said on hover.");
  return tooltipOf(trigger);
}

export async function openMore(
  user: UserEvent,
  repository: string,
): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: moreFor(repository) }));
  return screen.findByRole("menu");
}

export async function pickMore(
  user: UserEvent,
  repository: string,
  item: "Check now" | "Folder for new skills…" | "Stop following…",
): Promise<void> {
  const menu = await openMore(user, repository);
  await user.click(
    within(menu).getByRole("menuitem", {
      // "Check now" says when it was last checked beside its name.
      name: new RegExp(`^${item.replace("…", "")}`),
    }),
  );
}

export function shellWith(repositories: RepositoryRow[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.repositories = repositories;
  return shell;
}

/** A skill of a followed repository's branch `main`, in its folder `subpath` ("" for all of it), as the list has it. */
export function followedSkill(
  skillId: string,
  mode: ListedSkill["mode"],
  repository: string,
  subpath: string,
): ListedSkill {
  return listedSkill({
    skillId,
    mode,
    source: {
      label: repository,
      home: "git",
      refKind: "branch",
      ref: "main",
      commitSha: "4f2a9c1000000000000000000000000000000000",
      subpath,
      settled: `${skillId}-v1`,
    },
  });
}

/** The repository the team of {@link teamShell} follows. */
export const HANDLE = "acme/skills";

/** The button that says who gets the skills that `acme/skills` adds later. */
export function reach(): HTMLElement {
  return within(sourceRow(HANDLE)).getByRole("button", {
    name: new RegExp(`^${PICKER_NAME}`),
  });
}

/** A team following `acme/skills`, with every setting a control can show, and a bot to pick. */
export function teamShell(): SkillStoreShell {
  const shell = shellWith([writableRepository()]);
  shell.places = [
    environmentRow(ACME_PLACE),
    botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
  ];
  return shell;
}
