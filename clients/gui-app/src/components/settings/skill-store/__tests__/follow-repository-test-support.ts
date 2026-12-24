import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import type { ScannedRepositorySkill } from "@/lib/skill-store/skill-store-answers";
import {
  BRANCH_SCAN_SOURCE,
  openAddSkillDialog,
  submitRepoInput,
} from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  answered,
  labeledModeSelectOf,
  modeValue,
} from "./skill-store-test-support";

export const FOLLOWED_ALREADY =
  "acme/skills is followed already. Its new skills come by themselves.";
export const COULD_NOT_SET_NEW_SKILLS =
  "Couldn't set where new skills go. Set it in Settings.";
export const TICK = "New skills become pull requests here";
export const NO_SKILLS_YET =
  "No skills here yet. They come by themselves once the repository has some.";

export function scanned(
  name: string,
  left: { readonly alreadyHere?: boolean; readonly reserved?: boolean },
): ScannedRepositorySkill {
  return {
    name,
    description: `Instructions for ${name}.`,
    path: `skills/${name}`,
    alreadyHere: false,
    reserved: false,
    ...left,
  };
}

/** A shell whose scan finds `skills` in acme/skills, where Traycer may propose or may not. */
export function shellFinding(
  skills: readonly ScannedRepositorySkill[],
  mayPropose: boolean,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.onRepositoryScan = () =>
    answered({
      outcome: "ok",
      source: BRANCH_SCAN_SOURCE,
      truncated: false,
      mayPropose,
      skills,
    });
  return shell;
}

/** Add skill on the team's page, with acme/skills found. */
export async function findAcmeSkills(user: UserEvent): Promise<HTMLElement> {
  const dialog = await openAddSkillDialog(user);
  await submitRepoInput(user, dialog, "acme/skills");
  await within(dialog).findByRole("radiogroup", { name: "Follow or import" });
  return dialog;
}

/**
 * A shell whose scan finds acme/skills holding no skill: private, and one
 * Traycer may propose in, unless `scan` says other.
 */
export function shellFindingNone(scan: {
  readonly mayPropose?: boolean;
  readonly isPublic?: boolean | null;
  readonly unreadable?: readonly {
    readonly file: string;
    readonly message: string;
  }[];
}): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.onRepositoryScan = () =>
    answered({
      outcome: "empty",
      source: BRANCH_SCAN_SOURCE,
      mayPropose: true,
      isPublic: false,
      ...scan,
    });
  return shell;
}

/** Add skill on the team's page, with acme/skills found holding no skill. */
export async function findAcmeWithoutSkills(
  user: UserEvent,
): Promise<HTMLElement> {
  const dialog = await openAddSkillDialog(user);
  await submitRepoInput(user, dialog, "acme/skills");
  await within(dialog).findByRole("button", { name: "Follow" });
  return dialog;
}

export function choice(
  dialog: HTMLElement,
  name: "Follow" | "Import",
): HTMLElement {
  return within(dialog).getByRole("radio", { name });
}

export function checked(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

export function addButton(dialog: HTMLElement, count: number): HTMLElement {
  return within(dialog).getByRole("button", {
    name: count === 1 ? "Add 1 skill" : `Add ${String(count)} skills`,
  });
}

/** The button to add `count` skills, once a write that failed has given it back. */
export async function addButtonReady(
  dialog: HTMLElement,
  count: number,
): Promise<void> {
  await waitFor(() => {
    expect(addButton(dialog, count).hasAttribute("disabled")).toBe(false);
  });
}

export async function optionsOfSetting(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<(string | null)[]> {
  await user.click(labeledModeSelectOf(dialog, "Skill setting"));
  const options = screen
    .getAllByRole("option")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  return options;
}

export function settingOf(dialog: HTMLElement): string {
  return modeValue(labeledModeSelectOf(dialog, "Skill setting"));
}
