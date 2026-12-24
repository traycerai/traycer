import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import {
  findListRow,
  listedSkill,
  minutesAgo,
  type ListedSkill,
} from "./skill-store-test-support";

export function skillInUse(
  inUseVersion: string,
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: "v2",
    inUse: {
      version: inUseVersion,
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
    ...fields,
  });
}

export async function openHistory(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  await within(dialog).findAllByRole("listitem");
  return dialog;
}

/** The versions History lists, top to bottom, each as its text. */
export function entriesOf(dialog: HTMLElement): string[] {
  return within(dialog)
    .getAllByRole("listitem")
    .map((entry) => entry.textContent);
}

/** Whether `first` comes before `second` on the page. */
export function isAbove(first: HTMLElement, second: HTMLElement): boolean {
  return Boolean(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

/**
 * A text drawn once and plainly: one heading named `heading`, as the Skill tab
 * draws a `SKILL.md`, and no comparison, with neither side's title.
 */
export async function expectPlainText(
  dialog: HTMLElement,
  heading: string,
): Promise<HTMLElement> {
  await within(dialog).findByRole("heading", { name: heading });
  expect(
    within(dialog).getAllByRole("heading", { name: heading }),
  ).toHaveLength(1);
  expect(within(dialog).queryByTestId("diff-patch")).toBeNull();
  expect(within(dialog).queryByText("Before")).toBeNull();
  expect(within(dialog).queryByText("This version")).toBeNull();
  return within(dialog).getByRole("heading", { name: heading });
}

/**
 * The button of a file a version added, changed or deleted: Git's mark, read
 * by its word, then the path. The two are spaced only by layout.
 */
export function markedFile(
  mark: "Added" | "Modified" | "Deleted",
  path: string,
): RegExp {
  return new RegExp(`^${mark}\\s*${path.replaceAll(".", "\\.")}$`);
}
