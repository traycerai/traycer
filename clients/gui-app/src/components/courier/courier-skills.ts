import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";

const lines = new WeakMap<object, readonly ToolCallSkillChange[]>();

/**
 * The skill changes a projected segment draws as one line in place of a card
 * each, in order and all made in one environment, or `null` for a segment that
 * is no such line. The line keeps every change and folds them by skill as it
 * draws: what became of one that waited is the store's to say, and moves after
 * the run is over.
 */
export function courierSkillChangesOf(
  item: object,
): readonly ToolCallSkillChange[] | null {
  return lines.get(item) ?? null;
}

export function markCourierSkillChanges<T extends object>(
  item: T,
  changes: readonly ToolCallSkillChange[],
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
  changes: readonly ToolCallSkillChange[],
  more: readonly ToolCallSkillChange[],
): readonly ToolCallSkillChange[] | null {
  if (changes[0].environmentId !== more[0].environmentId) return null;
  const joined = [...changes, ...more];
  return joined.filter(
    ({ skillId }) =>
      !madeAndRemoved(joined.filter((change) => change.skillId === skillId)),
  );
}

function madeAndRemoved(ofSkill: readonly ToolCallSkillChange[]): boolean {
  return (
    ofSkill[0].operation === "create" &&
    ofSkill[ofSkill.length - 1].operation === "delete" &&
    ofSkill.every((change) => !change.waiting)
  );
}
