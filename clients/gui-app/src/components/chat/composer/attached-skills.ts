import { orderedWaitingChanges } from "@/components/settings/skill-store/skill-list-model";
import type { SkillListAnswer } from "@/hooks/skill-store/use-skill-store-reads";
import type { SkillReview } from "@/lib/composer/skill-review";
import {
  skillName,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { authorName, waitingAction } from "@/lib/skill-store/skill-store-words";

/** A skill as its environment's list has it now. */
type Standing =
  /** The list is not read, or cannot be. */
  | { readonly kind: "unknown" }
  | {
      readonly kind: "waiting";
      readonly skill: ListedSkill;
      /** Newest first. */
      readonly changes: readonly [WaitingChange, ...WaitingChange[]];
    }
  /** Somebody decided on it since it was attached. */
  | { readonly kind: "settled" };

/** A skill attached to a message: what the attachment holds, and more once the list is read. */
export interface AttachedSkill {
  readonly skillId: string;
  readonly name: string;
  /** What waits on it: "New skill", "2 changes". */
  readonly waits: string;
  readonly changes: number;
  /** The agent is asked to go through it. */
  readonly selected: boolean;
  readonly standing: Standing;
}

/** The skills of `review` in its own order, with what `list` says of each. */
export function attachedSkills(
  review: SkillReview,
  list: SkillListAnswer | undefined,
): readonly AttachedSkill[] {
  const listed =
    list === undefined || list === null
      ? null
      : new Map(list.skills.map((skill) => [skill.skillId, skill]));
  return review.skills.map(({ skillId, name, kind, changes, included }) => {
    const attached = { skillId, name, waits: kind, changes };
    if (listed === null)
      return {
        ...attached,
        selected: included,
        standing: { kind: "unknown" },
      };
    const skill = listed.get(skillId);
    if (skill === undefined || skill.waiting.length === 0)
      return { ...attached, selected: false, standing: { kind: "settled" } };
    const [newest, ...older] = orderedWaitingChanges(skill.waiting);
    const waiting = [newest, ...older] as const;
    return {
      skillId,
      name: skillName(skill),
      waits: waitingAction(skill, waiting),
      changes: waiting.length,
      selected: included,
      standing: { kind: "waiting", skill, changes: waiting },
    };
  });
}

/** The search leaves it: its name, or who made one of its changes, holds what was typed. */
export function attachedSkillMatches(
  { name, standing }: AttachedSkill,
  search: string,
): boolean {
  const authors =
    standing.kind === "waiting"
      ? standing.changes.map(({ by }) => authorName(by))
      : [];
  return [name, ...authors]
    .join("\n")
    .toLowerCase()
    .includes(search.trim().toLowerCase());
}

/** "1 skill", "11 skills". */
export function counted(count: number, one: "skill" | "change"): string {
  return `${String(count)} ${count === 1 ? one : `${one}s`}`;
}
