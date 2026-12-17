import type { ToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";

// OpenCode 2.x serves every agent of an environment from one skill catalog, so
// the host names each Traycer skill there by where it comes from:
// `traycer__env__<name>`, `traycer__task__<hash>__<name>` and
// `traycer__bot__<hash>__<name>`. An agent's `skill` call carries that id, but
// a person knows the skill by its name.
const TRAYCER_CATALOG_SKILL_ID =
  /^traycer__(?:env|(?:task|bot)__[0-9a-f]{24})__(.+)$/;

type ToolCallInput = {
  readonly inputSummary: string | null;
  readonly inputDetail: ToolInputDetail | null;
};

function traycerSkillName(value: string): string | null {
  return TRAYCER_CATALOG_SKILL_ID.exec(value)?.[1] ?? null;
}

/**
 * A `skill` call's input as the chat shows it: the skill's plain name in place
 * of its Traycer catalog id, both as the row's line and in its fields. Any
 * other call, and a skill that isn't Traycer's, is shown as the host recorded
 * it.
 */
export function skillCallDisplayInput(
  toolName: string,
  input: ToolCallInput,
): ToolCallInput {
  const detail = input.inputDetail;
  if (toolName !== "skill" || detail?.kind !== "fields") return input;
  const skillNames = detail.entries.map((entry) =>
    traycerSkillName(entry.value),
  );
  const skillName = skillNames.find((name) => name !== null) ?? null;
  if (skillName === null) return input;
  return {
    inputSummary: skillName,
    inputDetail: {
      kind: "fields",
      entries: detail.entries.map((entry, index) => ({
        ...entry,
        value: skillNames[index] ?? entry.value,
      })),
    },
  };
}
