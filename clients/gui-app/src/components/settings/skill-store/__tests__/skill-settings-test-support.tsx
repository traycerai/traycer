import { act, screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { notifyManager } from "@tanstack/react-query";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { writableRepository } from "./skill-repository-world";
import {
  SkillStoreShell,
  listedSkill,
  modeTooltipTriggerOf,
  mountSkillsPage,
  openSourcesTab,
  tooltipOf,
  type ListedSkill,
  type MountedSkillsPage,
  type RepositoryRow,
} from "./skill-store-test-support";

export const ADMINS_ONLY = "Only admins change this.";
export const NO_ANSWER: SkillsRequestResult = { kind: "no_response" };
export const UNREACHABLE = "Couldn't reach Traycer. Try again in a moment.";
/** How a skill an agent makes starts, under the switch it depends on. */
export const NEW_SKILL = "A new skill starts as";
/** How one that a followed repository adds does. */
export const FROM_FOLLOWED = "A new skill from a followed repository starts as";
export const PROPOSING = "Auto-update, agents propose";

/** Calls that change nothing about a skill or a setting: the reads, and the seen moment. */
const READS: ReadonlySet<SkillsRoute> = new Set<SkillsRoute>([
  "list",
  "deleted",
  "history",
  "version",
  "files",
  "traycer-files",
  "activity",
  "places",
  "seen",
  "repository/list",
  "repository/scan",
]);

/** What the page asked the store to change, in order. */
export function changesAsked(shell: SkillStoreShell): SkillsRoute[] {
  return shell.calls
    .map(({ route }) => route)
    .filter((route) => !READS.has(route));
}

type Setting = typeof NEW_SKILL | typeof FROM_FOLLOWED;

export function select(setting: Setting): HTMLElement {
  return screen.getByRole("combobox", { name: setting });
}

export function querySelect(setting: Setting): HTMLElement | null {
  return screen.queryByRole("combobox", { name: setting });
}

export function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

export function queryChangeFolder(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Change the folder" });
}

export function skillsSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Agents use these skills" });
}

export function builtInSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Get new built-in skills" });
}

export function isOn(control: HTMLElement): boolean {
  return control.getAttribute("aria-checked") === "true";
}

export function isDisabled(control: HTMLElement): boolean {
  return control.hasAttribute("disabled");
}

/** Who adds skills here: the switch, and under it how a new one starts. */
export function agentsBlock(): HTMLElement {
  return screen.getByTestId("skill-sources-agents");
}

export function githubBlock(): HTMLElement {
  return screen.getByTestId("skill-sources-github");
}

export async function openSources(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): Promise<MountedSkillsPage> {
  const page = mountSkillsPage(shell, "team", role);
  await openSourcesTab();
  return page;
}

/** Picks what is called `option`, whatever the line under it says. */
export async function choose(
  user: UserEvent,
  setting: Setting,
  option: string,
): Promise<void> {
  await user.click(select(setting));
  await user.click(
    within(await screen.findByRole("listbox")).getByText(option),
  );
}

/** Lets the page draw what the last read brought, which may look no different. */
export async function drawn(): Promise<void> {
  await act(
    () => new Promise<void>((resolve) => notifyManager.schedule(resolve)),
  );
}

/** What hovering a control that is off says. */
export async function onHover(control: HTMLElement): Promise<string> {
  const trigger = modeTooltipTriggerOf(control);
  if (trigger === null) throw new Error("Nothing is said on hover.");
  return tooltipOf(trigger);
}

/** A team whose new skills go to `acme/skills` as pull requests, into `folder`. */
export function shellRaisingIn(folder: string | null): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.repositories = [writableRepository()];
  shell.newSkillsIn = { sourceId: "repo-writable", folder };
  return shell;
}

export async function openFolderField(
  user: UserEvent,
): Promise<HTMLInputElement> {
  await user.click(button("Change the folder"));
  const field = screen.getByRole("textbox", { name: "Folder" });
  if (!(field instanceof HTMLInputElement)) throw new Error("Not a field.");
  return field;
}

export async function typeFolder(
  user: UserEvent,
  typed: string,
): Promise<void> {
  const field = screen.getByRole("textbox", { name: "Folder" });
  await user.clear(field);
  await user.paste(typed);
}

export function shellWith(repositories: RepositoryRow[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.repositories = repositories;
  return shell;
}

/** A skill of the followed `acme/skills`, as the list has it. */
export function followedSkill(
  skillId: string,
  mode: ListedSkill["mode"],
): ListedSkill {
  return listedSkill({
    skillId,
    mode,
    source: { kind: "repo", label: "acme/skills", home: "git" },
  });
}

/** What a repository's row says under its name. */
export function lineOf(name: string): HTMLElement {
  const line = within(githubBlock()).getByText(name, {
    selector: "div",
  }).nextElementSibling;
  if (!(line instanceof HTMLElement)) throw new Error(`No row for ${name}.`);
  return line;
}

export function actionsOf(name: string): HTMLElement | null {
  return screen.queryByRole("button", { name: `More actions for ${name}` });
}

export async function openActions(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  await user.click(button(`More actions for ${name}`));
  return screen.findByRole("menu");
}

export async function pickAction(
  user: UserEvent,
  name: string,
  action: "Check now" | "Stop following…",
): Promise<void> {
  const menu = await openActions(user, name);
  await user.click(within(menu).getByRole("menuitem", { name: action }));
}
