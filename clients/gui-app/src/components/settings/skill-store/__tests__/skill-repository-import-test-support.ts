import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

export const BRANCH_COMMIT = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";

export const BRANCH_SCAN_SOURCE = {
  label: "acme/skills",
  owner: "acme",
  repo: "skills",
  refKind: "branch" as const,
  ref: "main",
  commitSha: BRANCH_COMMIT,
  subpath: "",
};

export async function openAddSkillDialog(
  user: UserEvent,
): Promise<HTMLElement> {
  // Asked for afresh each time: the button drawn while the environment is read
  // is gone once the page is, and never comes on.
  const button = await waitFor(() => {
    const drawn = screen.getByRole("button", { name: "Add skill" });
    expect(drawn.hasAttribute("disabled")).toBe(false);
    return drawn;
  });
  await user.click(button);
  return screen.findByRole("dialog", { name: "Add skill" });
}

export async function submitRepoInput(
  user: UserEvent,
  dialog: HTMLElement,
  value: string,
): Promise<void> {
  const input = within(dialog).getByLabelText("From a repository");
  // Pasted: typed, every letter would render the whole page again.
  await user.clear(input);
  await user.paste(value);
  await user.click(within(dialog).getByRole("button", { name: "Find skills" }));
}
