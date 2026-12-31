import { within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import {
  bySource,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  byBot,
  byPerson,
  listedSkill,
  minutesAgo,
  waitingChange,
  type ListedSkill,
  type SkillSource,
} from "./skill-store-test-support";

export function newSkillProposal(
  skillId: string,
  version: string,
  description: string,
  at: number,
): ListedSkill {
  return listedSkill({
    skillId,
    shared: null,
    mode: "supervised",
    inUse: null,
    waiting: [
      waitingChange({
        version,
        name: skillId,
        description,
        places: [WHOLE_ENVIRONMENT],
        by: byBot("Scribe"),
        reason: "Added a reusable workflow.",
        at,
      }),
    ],
  });
}

export function ordinaryChangeSkill(
  skillId: string,
  version: string,
  description: string,
  at: number,
): ListedSkill {
  return listedSkill({
    skillId,
    shared: `${skillId}-v1`,
    mode: "supervised",
    inUse: {
      version: `${skillId}-v1`,
      name: skillId,
      description,
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(120),
    },
    waiting: [
      waitingChange({
        version,
        name: skillId,
        by: byPerson("Dana"),
        reason: "Clarified the checklist.",
        at,
        changes: { text: true, places: false },
      }),
    ],
  });
}

/** A skill imported from acme/skills, the repository's own text at `settled`. */
export function importedFrom(settled: string): SkillSource {
  return {
    label: "acme/skills",
    refKind: "branch",
    ref: "main",
    commitSha: "4f2a9c1000000000000000000000000000000000",
    subpath: "",
    settled,
  };
}

export function customizedRepositoryUpdate(input: {
  readonly at: number;
  readonly owner: ListedSkill["owner"];
}): ListedSkill {
  const skillId = "copy-changed";
  const name = "imported-notes";
  return listedSkill({
    skillId,
    owner: input.owner,
    customized: true,
    source: importedFrom(`${skillId}-settled`),
    shared: `${skillId}-ours`,
    mode: "supervised",
    inUse: {
      version: `${skillId}-ours`,
      name,
      description: "Team edits of an import.",
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(180),
    },
    waiting: [
      waitingChange({
        version: "changed-source-v2",
        name,
        by: bySource("acme/skills"),
        reason: "",
        at: input.at,
      }),
    ],
  });
}

export function competingImportedSkill(input: {
  readonly reviewer: boolean;
}): ListedSkill {
  const skillId = "copy-review";
  const name = "review-rules";
  return listedSkill({
    skillId,
    reviewer: input.reviewer,
    customized: true,
    source: importedFrom(`${skillId}-settled`),
    shared: `${skillId}-ours`,
    mode: "supervised",
    inUse: {
      version: `${skillId}-ours`,
      name,
      description: "Team review rules.",
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(180),
    },
    waiting: [
      waitingChange({
        version: "review-agent-w1",
        name,
        by: byBot("Release bot"),
        reason: "Added release checks.",
        at: minutesAgo(25),
      }),
      waitingChange({
        version: "review-source-w2",
        name,
        by: bySource("acme/skills"),
        reason: "",
        at: minutesAgo(40),
      }),
    ],
  });
}

/** A store that settles whatever it is asked to: one in use has nothing waiting then, and a new one is gone. */
export function shellWithSettlement(
  skills: readonly ListedSkill[],
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [...skills];
  for (const skill of skills) {
    if (skill.shared !== null) {
      shell.addVersion(
        skill.shared,
        { "SKILL.md": `Current text for ${skill.skillId}.\n` },
        { name: skill.inUse?.name ?? skill.skillId },
      );
    }
    for (const change of skill.waiting) {
      shell.addVersion(
        change.version,
        { "SKILL.md": `Proposed ${change.version} for ${skill.skillId}.\n` },
        { name: change.name, gone: change.gone },
      );
    }
  }
  shell.onWrite = (operation) => {
    const skillId = String(operation.skillId);
    shell.skills = shell.skills.flatMap((skill) => {
      if (skill.skillId !== skillId) return [skill];
      return skill.inUse === null ? [] : [{ ...skill, waiting: [] }];
    });
    return answered({
      outcome: "live",
      skillId,
      version: `settled-${skillId}`,
    });
  };
  return shell;
}

export async function tickSkill(
  user: UserEvent,
  strip: HTMLElement,
  skillName: string,
): Promise<void> {
  await user.click(
    within(strip).getByRole("checkbox", { name: `Select ${skillName}` }),
  );
}
