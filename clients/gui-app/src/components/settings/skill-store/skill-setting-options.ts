import {
  skillIsCustomized,
  skillIsFollowed,
  skillSourceOf,
  type ListedSkill,
  type SkillRepository,
  type SkillSetting,
  type SkillSource,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  formatNaturalList,
  skillModeLabel,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import {
  followedSkillOptions,
  skillModeOptions,
  replaceEditsQuestion,
  whileInUse,
  whileWaiting,
  type SetModeQuestion,
  type SkillSettingOption,
} from "./skill-dialog-words";

/** The repository whose version Auto-update puts in place of edits made here; null where there are none, or the person may not set it. */
export function replacedOnAutoUpdate(skill: ListedSkill): SkillSource | null {
  return skill.reviewer && skillIsCustomized(skill)
    ? skillSourceOf(skill)
    : null;
}

/**
 * The question before `skills`, each of which can be set to `setting`, are:
 * where that replaces edits, puts a change in use that nobody has decided on,
 * or takes one out of use. Null where it only changes who decides from now on.
 */
export function setModeQuestion(
  setting: SkillSetting,
  skills: readonly SkillWithCopy[],
): SetModeQuestion | null {
  const named = (those: readonly SkillWithCopy[]) =>
    formatNaturalList(those.map(({ inUse }) => inUse.name));
  const edited =
    setting === "auto_update"
      ? skills.filter((skill) => replacedOnAutoUpdate(skill) !== null)
      : [];
  const moved = skills.filter(
    (skill) =>
      !edited.includes(skill) &&
      (skill.mode === "self_evolving") !== (setting === "self_evolving") &&
      skill.waiting.some((change) => sourceUpdateName(change) === null),
  );
  if (setting === "self_evolving")
    return moved.length === 0
      ? null
      : {
          title: "Use the waiting changes?",
          description: `A change waits on ${named(moved)}. On Self-evolving, agents use it at once, with no review.`,
          action: skillModeLabel(setting),
        };
  const stops =
    moved.length === 0
      ? null
      : {
          title: "Stop using the latest changes?",
          description: `Agents use a change to ${named(moved)} that nobody has approved yet. On ${skillModeLabel(setting)}, it stops and waits.`,
          action: skillModeLabel(setting),
        };
  if (edited.length === 0) return stops;
  const replaces = replaceEditsQuestion(
    edited.map(({ inUse }) => inUse.name),
    edited.every(({ owner }) => owner.kind === "user"),
  );
  return stops === null
    ? replaces
    : {
        ...replaces,
        description: `${replaces.description} ${stops.description}`,
      };
}

/**
 * What the skill can be set to. Whether Traycer may raise pull requests in a
 * followed skill's repository is told by `repositories`, those of the skill's
 * own environment, which follows it.
 */
export function settingOptions(
  skill: ListedSkill,
  repositories: readonly SkillRepository[],
  onReview: (change: WaitingChange) => void,
): readonly SkillSettingOption<SkillSetting>[] {
  const source = skillSourceOf(skill);
  if (source === null || !skillIsFollowed(skill)) {
    const options = skillModeOptions(source);
    return skill.mode === "self_evolving"
      ? whileInUse(options, skill.waiting, skill.owner)
      : whileWaiting(options, skill.waiting, onReview);
  }
  const from = repositories.find((repository) =>
    repository.skills.some(({ skillId }) => skillId === skill.skillId),
  );
  // One that has the setting keeps it, also once Traycer may no longer propose.
  if (from?.mayPropose === true || skill.agentsPropose)
    return followedSkillOptions("offered");
  return followedSkillOptions(
    from === undefined ? null : { off: source.label },
  );
}
