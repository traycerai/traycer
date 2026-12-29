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
import { SkillStoreShell, answered } from "./skill-store-test-support";

// The names of the controls of the window for a found repository, in one place.
export const LATER = "Skills added later";
export const MODE = "Mode";
export const WHO_GETS_THEM = "Who gets them";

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

export function followButton(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Follow" });
}

/** "Import 2", or "Ask to add 2" where it will wait for an admin; the bare words while none is picked. */
export function importButton(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", {
    name: /^(Import|Ask to add)( \d+)?$/,
  });
}

/** The switch of a found skill, which Follow has. */
export function skillSwitch(dialog: HTMLElement, name: string): HTMLElement {
  return within(dialog).getByRole("switch", { name });
}

export function modeOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("combobox", { name: MODE });
}

export function laterOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("combobox", { name: LATER });
}

/** What an open list of options offers, top to bottom, closed again. */
export async function optionsOfField(
  user: UserEvent,
  field: HTMLElement,
): Promise<{ readonly words: string; readonly off: boolean }[]> {
  await user.click(field);
  const options = screen.getAllByRole("option").map((option) => ({
    words: option.textContent,
    off: option.getAttribute("aria-disabled") === "true",
  }));
  await user.keyboard("{Escape}");
  return options;
}

export async function chooseIn(
  user: UserEvent,
  field: HTMLElement,
  label: string,
): Promise<void> {
  await user.click(field);
  await user.click(
    await screen.findByRole("option", { name: new RegExp(`^${label}`) }),
  );
}

/** Until the window of a follow that was made has gone. */
export async function followClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: /^Add/ })).toBeNull();
  });
}
