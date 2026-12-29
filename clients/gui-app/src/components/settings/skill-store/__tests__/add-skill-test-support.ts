import { fireEvent, screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { PICKER_NAME } from "./skill-store-test-support";

export const encoder = new TextEncoder();

/** What Add skill says of what was given when a skill cannot hold it. */
export function tooLarge(name: string): string {
  return `${name} is too large. A skill can have up to 12 MB.`;
}

/** What is said of a name in `SKILL.md` that no skill can have, with one that a skill can. */
export function nameRefused(name: string, asIn: string): string {
  return `The name "${name}" can't be used. Use lowercase letters, numbers and hyphens, as in ${asIn}.`;
}

/** What Add skill says of a name the environment has already, in one place. */
export const NAME_IN_USE = "This name is in use. Rename it in the file.";

/** What Add skill says while new skills go to `repository` as pull requests, and whether everyone can read it. */
export function opensPullRequest(
  repository: string,
  isPublic: boolean,
): string {
  return `Opens a pull request in ${repository}. The skill arrives once it merges.${isPublic ? " The repository is public." : ""}`;
}

export function skillMarkdown(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\nSteps.\n`;
}

export function makeFile(name: string, bytes: Uint8Array): File {
  return new File([new Uint8Array(bytes)], name);
}

/** The read skill, once the window shows it: its `SKILL.md`, by the name in its front matter. */
export async function shownSkill(
  dialog: HTMLElement,
  name: string,
): Promise<HTMLElement> {
  return within(dialog).findByText(new RegExp(`name: ${name}\\b`));
}

/** What stands in the window where what a member adds waits for an admin. */
export function onceApproved(it: "it" | "them"): string {
  return `Agents use ${it} once an admin approves ${it}.`;
}

/** What a member who adds for everyone's Personal too is told, in the window and in the notice. */
export function usedHereFirst(it: "it" | "them"): string {
  return `Agents in Acme use ${it} at once. Members' own agents get ${it} once an admin approves.`;
}

/** The window's "Who gets …" panel, opened; `name` is what its button says before the reach. */
async function openWho(
  user: UserEvent,
  dialog: HTMLElement,
  name: "Who gets it" | "Who gets them",
): Promise<HTMLElement> {
  await user.click(
    within(dialog).getByRole("button", { name: new RegExp(`^${name}`) }),
  );
  return screen.findByRole("dialog", { name: PICKER_NAME });
}

/** Picks the team and everyone's Personal in the window, and applies. */
export async function pickEveryone(
  user: UserEvent,
  dialog: HTMLElement,
  name: "Who gets it" | "Who gets them",
): Promise<void> {
  const panel = await openWho(user, dialog, name);
  await user.click(
    within(panel).getByRole("radio", { name: /everyone's Personal/ }),
  );
  await user.click(within(panel).getByRole("button", { name: "Apply" }));
}

/** Picks "only some" in the window, presses these tasks and bots, and applies. */
export async function pickOnly(
  user: UserEvent,
  dialog: HTMLElement,
  name: "Who gets it" | "Who gets them",
  boxes: readonly string[],
): Promise<void> {
  const panel = await openWho(user, dialog, name);
  await user.click(
    within(panel).getByRole("radio", { name: "Only some tasks and bots" }),
  );
  for (const box of boxes)
    await user.click(await within(panel).findByRole("checkbox", { name: box }));
  await user.click(within(panel).getByRole("button", { name: "Apply" }));
}

/** Picks `files` with the window's folder picker. */
export function giveFolderPicker(
  dialog: HTMLElement,
  files: readonly File[],
): void {
  const folderInput = dialog.querySelector("input[webkitdirectory]");
  if (!(folderInput instanceof HTMLInputElement)) {
    throw new Error("expected the folder chooser input");
  }
  fireEvent.change(folderInput, { target: { files } });
}

/** Chooses a folder holding `files`, each by its path from the folder. */
export function chooseFolder(
  dialog: HTMLElement,
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): void {
  // jsdom gives a File no webkitRelativePath, which a real folder pick sets.
  const chosen = files.map(({ path, bytes }) => {
    const file = makeFile(path.split("/").at(-1) ?? path, bytes);
    Object.defineProperty(file, "webkitRelativePath", { value: path });
    return file;
  });
  giveFolderPicker(dialog, chosen);
}
