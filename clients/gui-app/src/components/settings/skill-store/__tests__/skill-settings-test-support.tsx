import { act, screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { notifyManager } from "@tanstack/react-query";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { writableRepository } from "./skill-repository-world";
import {
  SkillStoreShell,
  modeTooltipTriggerOf,
  mountSkillsPage,
  openSettingsTab,
  tooltipOf,
  type MountedSkillsPage,
} from "./skill-store-test-support";

export const ADMINS_ONLY = "Only admins change this.";
export const NO_ANSWER: SkillsRequestResult = { kind: "no_response" };
/** The second option of "From a followed repository", with its line. */
export const PROPOSING_OPTION =
  "Auto-update, agents proposeAn agent's change becomes a pull request.";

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

type Setting = "Made here" | "From a followed repository";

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
  return screen.getByRole("switch", { name: "Skills" });
}

export function isOn(control: HTMLElement): boolean {
  return control.getAttribute("aria-checked") === "true";
}

export function isDisabled(control: HTMLElement): boolean {
  return control.hasAttribute("disabled");
}

export function newSkillsBlock(): HTMLElement {
  return screen.getByTestId("skills-settings-new");
}

export async function openSettings(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): Promise<MountedSkillsPage> {
  const page = mountSkillsPage(shell, "team", role);
  await openSettingsTab();
  return page;
}

export async function choose(
  user: UserEvent,
  setting: Setting,
  option: string,
): Promise<void> {
  await user.click(select(setting));
  await user.click(await screen.findByRole("option", { name: option }));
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
