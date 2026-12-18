import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";

const lines = new WeakMap<object, ToolCallSkillChange>();

/**
 * The skill change a projected segment draws as a line in place of its card,
 * or `null` for one that is no such line.
 */
export function courierSkillChangeOf(item: object): ToolCallSkillChange | null {
  return lines.get(item) ?? null;
}

export function markCourierSkillChange<T extends object>(
  item: T,
  change: ToolCallSkillChange,
): T {
  lines.set(item, change);
  return item;
}
