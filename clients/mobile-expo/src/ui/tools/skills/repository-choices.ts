import {
  followedSkillOptions,
  skillModeOptions,
  type SkillSettingOption,
} from "@/components/settings/skill-store/skill-dialog-words";
import type {
  ScannedRepositorySkill,
  SkillList,
  SkillRepositoryFound,
  SkillRepositorySource,
  SkillSetting,
} from "@/lib/skill-store/skill-store-answers";

/** The most skills one import takes. */
export const MAX_IMPORT = 64;

/** Whose environment it is and how skills start in it. */
export type AddSettings = Pick<
  SkillList,
  "reviewer" | "newSkillsMode" | "followedSkillsPropose"
>;

/** The skill can come: the environment has none of its name, and the name is not Traycer's. */
export function comes(skill: ScannedRepositorySkill): boolean {
  return !skill.alreadyHere && !skill.reserved;
}

export function tickedAtFirst(
  skills: readonly ScannedRepositorySkill[],
): ReadonlySet<string> {
  return new Set(
    skills
      .filter(comes)
      .slice(0, MAX_IMPORT)
      .map((skill) => skill.name),
  );
}

/** More skills could come than one import takes, and as many are ticked. */
export function importIsFull(
  skills: readonly ScannedRepositorySkill[],
  ticked: ReadonlySet<string>,
): boolean {
  return ticked.size >= MAX_IMPORT && skills.filter(comes).length > MAX_IMPORT;
}

/**
 * The setting skills from the repository start on until a reviewer picks
 * another. A member's start as new skills do here, whatever is sent. One taken
 * at a commit or a tag has no update to take.
 */
export function startsOn(
  { source, mayPropose }: Pick<SkillRepositoryFound, "source" | "mayPropose">,
  follows: boolean,
  { reviewer, newSkillsMode, followedSkillsPropose }: AddSettings,
): SkillSetting {
  if (source.refKind === "pinned") return "frozen";
  if (!reviewer) return newSkillsMode;
  return follows && mayPropose && followedSkillsPropose
    ? "auto_update_proposing"
    : "auto_update";
}

export function settingOptions(
  { source, mayPropose }: SkillRepositoryFound,
  follows: boolean,
  personal: boolean,
): readonly SkillSettingOption<SkillSetting>[] {
  const from = { kind: "repo", label: source.label } as const;
  if (follows) return followedSkillOptions(from, mayPropose);
  return skillModeOptions(source.refKind === "pinned" ? null : from, personal);
}

export function shortSha({ commitSha }: SkillRepositorySource): string {
  return commitSha.slice(0, 7);
}

export function whyNoneComes(
  skills: readonly ScannedRepositorySkill[],
  follows: boolean,
): string {
  if (!skills.every(({ alreadyHere }) => alreadyHere))
    return "None of its skills can be added.";
  return follows
    ? "All its skills are here already. Remove them first to follow it."
    : "All its skills are here already.";
}
