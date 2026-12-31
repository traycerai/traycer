import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import {
  WHOLE_ENVIRONMENT,
  listedSkill,
  minutesAgo,
  type ListedSkill,
  type SkillMode,
  type SkillSourceRef,
} from "./skill-store-test-support";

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

export const PINNED_COMMIT = "1234567890abcdef1234567890abcdef12345678";

/** What a scan found at a tag or a commit, which gets no updates. */
export const PINNED_SCAN_SOURCE = {
  label: "acme/skills",
  owner: "acme",
  repo: "skills",
  refKind: "pinned" as const,
  ref: PINNED_COMMIT,
  commitSha: PINNED_COMMIT,
  subpath: "",
};

export function branchSkillSource(settled: string): SkillSourceRef {
  return {
    label: "acme/skills",
    refKind: "branch",
    ref: "main",
    commitSha: BRANCH_COMMIT,
    subpath: "",
    settled,
  };
}

export function pinnedSkillSource(settled: string): SkillSourceRef {
  return {
    label: "acme/skills",
    refKind: "pinned",
    ref: PINNED_COMMIT,
    commitSha: PINNED_COMMIT,
    subpath: "",
    settled,
  };
}

export function importedSkill(fields: {
  readonly skillId: string;
  readonly name: string;
  readonly version: string;
  readonly mode: SkillMode;
  readonly customized: boolean;
  readonly source: SkillSourceRef;
  readonly waiting: ListedSkill["waiting"];
}): ListedSkill {
  return listedSkill({
    skillId: fields.skillId,
    mode: fields.mode,
    customized: fields.customized,
    source: fields.source,
    shared: fields.version,
    inUse: {
      version: fields.version,
      name: fields.name,
      description: `Instructions for ${fields.name}.`,
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(10),
    },
    waiting: fields.waiting,
  });
}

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
