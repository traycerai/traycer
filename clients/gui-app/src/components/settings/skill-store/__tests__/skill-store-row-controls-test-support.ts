import "../../../../../__tests__/test-browser-apis";
import { screen } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import { writableRepository } from "./skill-repository-world";
import {
  SkillStoreShell,
  findListRow,
  listedSkill,
  traycerSkill,
  type ListedSkill,
} from "./skill-store-test-support";

/** Made here, on Self-evolving. */
export const NOTES = listedSkill({ skillId: "notes" });
/** Imported from a branch and edited here since, on Supervised. */
export const CHECKS = importedSkill({
  skillId: "checks",
  name: "checks",
  version: "checks-v2",
  mode: "supervised",
  customized: true,
  source: branchSkillSource("checks-v1"),
  waiting: [],
});
/** Of the followed repository, in which Traycer may raise pull requests. */
export const DEPLOY = listedSkill({
  skillId: "deploy",
  mode: "auto_update",
  source: { kind: "repo", label: "acme/skills", home: "git" },
});

/** What the store holds once `operation` is made. */
function afterWrite(
  skills: readonly ListedSkill[],
  operation: Record<string, unknown>,
): ListedSkill[] {
  const { kind, skillId, mode } = operation;
  if (kind === "delete")
    return skills.filter((skill) => skill.skillId !== skillId);
  if (mode !== "frozen" && mode !== "auto_update") return [...skills];
  return skills.map((skill) =>
    skill.skillId === skillId ? { ...skill, mode, customized: false } : skill,
  );
}

/** One skill of each kind: made here, imported, followed, and Traycer's, one on and one off. */
export function shellOfEveryKind(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [NOTES, CHECKS, DEPLOY];
  shell.traycerSkills = [
    traycerSkill({ name: "traycer-review" }),
    traycerSkill({ name: "traycer-debate", off: { by: "Dana", at: 1 } }),
  ];
  shell.repositories = [
    { ...writableRepository(), skills: [{ skillId: "deploy" }] },
  ];
  const answerWrite = shell.onWrite;
  shell.onWrite = (operation) => {
    shell.skills = afterWrite(shell.skills, operation);
    return answerWrite(operation);
  };
  return shell;
}

export function noDialogIsOpen(): boolean {
  return screen.queryByRole("dialog") === null;
}

export function box(name: string): HTMLElement {
  return screen.getByRole("checkbox", { name: `Select ${name}` });
}

export function isTicked(name: string): boolean {
  return box(name).getAttribute("aria-checked") === "true";
}

export async function tick(user: UserEvent, ...names: string[]): Promise<void> {
  await findListRow(names[0]);
  for (const name of names) await user.click(box(name));
}

export function press(user: UserEvent, name: string): Promise<void> {
  return user.click(screen.getByRole("button", { name }));
}
