import type {
  BotPick,
  SkillsPick,
  SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import type { TraycerSkill } from "@/lib/skill-store/skill-store-answers";
import {
  ENVIRONMENT_ID,
  listedSkill,
  minutesAgo,
  traycerSkill,
  waitingChange,
  type ListedSkill,
  type Owner,
  type Place,
} from "./skill-store-test-support";

/**
 * A team with skills at every level the list shows: its environment, two
 * tasks, and bots in them. The model's cases and the page's cases list the
 * same world.
 */

export const TEAM_ENVIRONMENT: SkillsPickEnvironment = {
  environmentId: ENVIRONMENT_ID,
  name: "traycerai",
  personal: false,
};
export const PERSONAL_ENVIRONMENT: SkillsPickEnvironment = {
  environmentId: "env-personal",
  name: "Personal",
  personal: true,
};
export const TEAM_OWNER: Owner = {
  kind: "team",
  name: "traycerai",
  environmentId: ENVIRONMENT_ID,
};
export const PERSONAL_OWNER: Owner = {
  kind: "user",
  name: null,
  environmentId: "env-personal",
};
export const ACME_OWNER: Owner = {
  kind: "team",
  name: "Acme",
  environmentId: "env-acme",
};

export const WHOLE_ENVIRONMENT: Place = { kind: "environment" };
export const EVERYWHERE: Place = { kind: "all_users" };
export const RELEASE_TASK_ID = "task-release";
export const HOTFIX_TASK_ID = "task-hotfix";
export const RELEASE_TASK: Place = {
  kind: "factory",
  taskId: RELEASE_TASK_ID,
  name: "Release 2.1",
};
export const HOTFIX_TASK: Place = {
  kind: "factory",
  taskId: HOTFIX_TASK_ID,
  name: "Hotfix",
};
export const RELEASE_BOT: Extract<Place, { readonly kind: "bot" }> = {
  kind: "bot",
  taskId: RELEASE_TASK_ID,
  chatId: "chat-release",
  name: "Release bot",
};
export const DOCS_BOT: Place = {
  kind: "bot",
  taskId: RELEASE_TASK_ID,
  chatId: "chat-docs",
  name: "Docs bot",
};
export const HOTFIX_BOT: Extract<Place, { readonly kind: "bot" }> = {
  kind: "bot",
  taskId: HOTFIX_TASK_ID,
  chatId: "chat-hotfix",
  name: "Hotfix bot",
};

export const TEAM_PICK: SkillsPick = {
  kind: "environment",
  environment: TEAM_ENVIRONMENT,
};
export const PERSONAL_PICK: SkillsPick = {
  kind: "environment",
  environment: PERSONAL_ENVIRONMENT,
};
export const RELEASE_TASK_PICK: SkillsPick = {
  kind: "task",
  taskId: RELEASE_TASK_ID,
  name: "Release 2.1",
  environment: TEAM_ENVIRONMENT,
};
export const RELEASE_BOT_PICK: BotPick = {
  kind: "bot",
  taskId: RELEASE_TASK_ID,
  chatId: "chat-release",
  name: "Release bot",
  appearance: null,
  taskName: "Release 2.1",
  environment: TEAM_ENVIRONMENT,
};

/** Traycer's skills as this environment has them: one, which is on. */
export const TRAYCER_SKILLS: readonly TraycerSkill[] = [
  traycerSkill({ name: "traycer-review", description: "Reviews a change." }),
];

type CopyInUse = NonNullable<ListedSkill["inUse"]>;

/** A skill with a copy in use, as the store lists it; `copy` overrides what the copy says. */
export function skillWithCopy(
  owner: Owner,
  name: string,
  copy: Partial<CopyInUse> & { readonly places: readonly Place[] },
): ListedSkill {
  return listedSkill({
    skillId: name,
    owner,
    inUse: {
      version: `${name}-v1`,
      name,
      description: null,
      changedAt: minutesAgo(10),
      ...copy,
    },
  });
}

/** A skill with a copy in use on `places`, as the store lists it. */
export function skillOn(
  owner: Owner,
  name: string,
  places: readonly Place[],
): ListedSkill {
  return skillWithCopy(owner, name, { places });
}

/** `skill` with one change waiting on it, asked `minutes` ago. */
export function withWaiting(
  skill: ListedSkill,
  version: string,
  minutes: number,
): ListedSkill {
  return {
    ...skill,
    waiting: [waitingChange({ version, at: minutesAgo(minutes) })],
  };
}

/** A new skill that only waits: nothing is in use, so its waiting change says where it would apply. */
export function newSkillWaiting(
  name: string,
  places: readonly Place[],
  minutes: number,
): ListedSkill {
  return {
    ...listedSkill({ skillId: name, owner: TEAM_OWNER }),
    shared: null,
    inUse: null,
    waiting: [
      waitingChange({
        version: `${name}-w`,
        name,
        places,
        changes: { text: true, places: true },
        at: minutesAgo(minutes),
      }),
    ],
  };
}

export function teamSkills(): ListedSkill[] {
  return [
    skillOn(TEAM_OWNER, "style-guide", [WHOLE_ENVIRONMENT]),
    skillOn(TEAM_OWNER, "alpha-rule", [WHOLE_ENVIRONMENT]),
    skillOn(TEAM_OWNER, "everywhere-rule", [EVERYWHERE]),
    skillOn(TEAM_OWNER, "release-checklist", [RELEASE_TASK]),
    skillOn(TEAM_OWNER, "release-notes", [RELEASE_TASK]),
    skillOn(TEAM_OWNER, "hotfix-notes", [HOTFIX_TASK]),
    skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT]),
    skillOn(TEAM_OWNER, "triage", [HOTFIX_BOT]),
    skillOn(TEAM_OWNER, "shared-on-bots", [RELEASE_BOT, DOCS_BOT]),
  ];
}
