import type { AgentSkillChange } from "@/components/chat/segments/skill-change-standing";

/** A change a line draws, and the block of the card the line drew it from. */
export interface CourierSkillChange extends AgentSkillChange {
  readonly blockId: string;
}

const lines = new WeakMap<object, readonly CourierSkillChange[]>();

/**
 * The skill changes a projected segment draws as one line in place of a card
 * each, in order and all made in one environment, or `null` for a segment that
 * is no such line. The line keeps every change and folds them by skill as it
 * draws: what became of one that waited is the store's to say, and moves after
 * the run is over.
 */
export function courierSkillChangesOf(
  item: object,
): readonly CourierSkillChange[] | null {
  return lines.get(item) ?? null;
}

export function markCourierSkillChanges<T extends object>(
  item: T,
  changes: readonly CourierSkillChange[],
): T {
  lines.set(item, changes);
  return item;
}

/**
 * `changes` with a later run's after them, or `null` when the two do not join:
 * a line opens on one environment's Skills page. A skill made and removed again
 * with nobody asked is left out, as a document is: the person never saw it
 * exist.
 */
export function joinedSkillChanges(
  changes: readonly CourierSkillChange[],
  more: readonly CourierSkillChange[],
): readonly CourierSkillChange[] | null {
  if (changes[0].environmentId !== more[0].environmentId) return null;
  const joined = [...changes, ...more];
  return joined.filter(
    ({ skillId }) =>
      !madeAndRemoved(joined.filter((change) => change.skillId === skillId)),
  );
}

function madeAndRemoved(ofSkill: readonly CourierSkillChange[]): boolean {
  return (
    ofSkill[0].operation === "create" &&
    ofSkill[ofSkill.length - 1].operation === "delete" &&
    ofSkill.every((change) => !change.waiting)
  );
}
