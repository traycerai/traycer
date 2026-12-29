import { fireEvent, screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import {
  SkillStoreShell,
  answered,
  findListRow,
  listedSkill,
  mountSkillsPage,
  turnable,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

export const FILES: Readonly<Record<string, string>> = {
  "SKILL.md":
    "---\nname: notes\ndescription: Keeps notes.\n---\nWrite them down.\n",
  "notes.md": "Short lines.\n",
};

export const NOTES = turnable(
  listedSkill({ skillId: "notes", mode: "supervised" }),
  true,
);

export function shellOfNotes(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [NOTES];
  shell.addVersion("notes-v1", FILES, { name: "notes" });
  return shell;
}

/** `NOTES` with another version in use and shared. */
export function atVersion(version: string): ListedSkill {
  if (NOTES.inUse === null) throw new Error("notes has a copy");
  return { ...NOTES, shared: version, inUse: { ...NOTES.inUse, version } };
}

/** The page reads its lists again, as it does when the window comes to the front. */
export function readAgain(): void {
  fireEvent(window, new Event("focus"));
}

export async function openNotes(
  shell: SkillStoreShell,
  user: UserEvent,
): Promise<HTMLElement> {
  mountSkillsPage(shell, "team", "admin");
  await user.click(await findListRow("notes"));
  return screen.findByRole("dialog", { name: "notes" });
}

export function textOf(dialog: HTMLElement, path: string): HTMLTextAreaElement {
  return within(dialog).getByRole<HTMLTextAreaElement>("textbox", {
    name: `Text of ${path}`,
  });
}

export function choose(
  user: UserEvent,
  dialog: HTMLElement,
  path: string,
): Promise<void> {
  return user.click(within(dialog).getByRole("button", { name: path }));
}

/** Opens `path` for editing and types `more` at its end. */
export async function typeInto(
  user: UserEvent,
  dialog: HTMLElement,
  path: string,
  more: string,
): Promise<HTMLTextAreaElement> {
  await choose(user, dialog, path);
  await user.click(await within(dialog).findByRole("button", { name: "Edit" }));
  const box = textOf(dialog, path);
  await user.type(box, more);
  return box;
}

export function save(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: /^Save/ });
}

/** Why Save is off; null while it is not. */
export function whyOff(dialog: HTMLElement): string | null {
  return save(dialog).getAttribute("aria-description");
}
/** The store takes a save as the next version, `notes-v2`. */
export function takingSaves(shell: SkillStoreShell): SkillStoreShell {
  shell.onWrite = () => {
    shell.addVersion("notes-v2", FILES, {});
    shell.skills = [atVersion("notes-v2")];
    return answered({
      outcome: "live",
      skillId: "notes",
      version: "notes-v2",
    });
  };
  return shell;
}

export const PROPOSAL = waitingChange({ version: "notes-w1", name: "notes" });

/** On Self-evolving, where agents here use the change that waits for the other places. */
export function usingTheProposal(): ListedSkill {
  if (NOTES.inUse === null) throw new Error("notes has a copy");
  return {
    ...NOTES,
    mode: "self_evolving",
    inUse: { ...NOTES.inUse, version: "notes-w1" },
    waiting: [PROPOSAL],
  };
}
