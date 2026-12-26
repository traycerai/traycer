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
  whileInUse,
  whileWaiting,
  type SkillSettingOption,
} from "./skill-dialog-words";

/** The repository whose version Auto-update puts in place of edits made here; null where there are none, or the person may not set it. */
export function replacedOnAutoUpdate(skill: ListedSkill): SkillSource | null {
  return skill.reviewer && skillIsCustomized(skill)
    ? skillSourceOf(skill)
    : null;
}

/** What setting several skills at once is asked first. */
interface SetModeQuestion {
  readonly title: string;
  readonly description: string;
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
  if (setting === "auto_update") {
    const edited = skills.filter(
      (skill) => replacedOnAutoUpdate(skill) !== null,
    );
    return edited.length === 0
      ? null
      : {
          title: "Replace the edits made here?",
          description: `Agents will use each repository's latest version. That replaces the edits made here to ${named(edited)}. The earlier versions stay in History.`,
        };
  }
  const moved = skills.filter(
    ({ mode, waiting }) =>
      (mode === "self_evolving") !== (setting === "self_evolving") &&
      waiting.some((change) => sourceUpdateName(change) === null),
  );
  if (moved.length === 0) return null;
  return setting === "self_evolving"
    ? {
        title: "Use the waiting changes?",
        description: `A change waits on ${named(moved)}. On Self-evolving, agents use it at once, with no review.`,
      }
    : {
        title: "Stop using the latest changes?",
        description: `Agents use a change to ${named(moved)} that nobody has accepted yet. On ${skillModeLabel(setting)}, it stops and waits.`,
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
    const options = skillModeOptions(source, skill.owner.kind === "user");
    return skill.mode === "self_evolving"
      ? whileInUse(options, skill.waiting, skill.owner)
      : whileWaiting(options, skill.waiting, onReview);
  }
  const mayPropose = repositories.some(
    (repository) =>
      repository.mayPropose &&
      repository.skills.some(({ skillId }) => skillId === skill.skillId),
  );
  return followedSkillOptions(source, mayPropose || skill.agentsPropose);
}
