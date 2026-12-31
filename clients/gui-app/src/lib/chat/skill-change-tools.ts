import { traycerToolName } from "@traycer/protocol/host/agent/gui/traycer-tool-name";

/** Settles what waits on a skill: accepts it, declines it or merges it. The second is what older chats, and computers from before the new name, call it. */
const SETTLING_TOOLS: ReadonlySet<string> = new Set([
  "traycer_finish_skill_review",
  "traycer_reconcile_skill",
]);

const SKILL_CHANGE_TOOLS: ReadonlySet<string> = new Set([
  "traycer_save_skill",
  "traycer_delete_skill",
  "traycer_restore_skill",
  ...SETTLING_TOOLS,
]);

/**
 * Whether a tool call is an agent's own call of a tool that changes a skill,
 * under any spelling a harness reports it by. The chat shows such a change as
 * the card the host writes for it, never as the call's row: the host cannot
 * tell which row a card belongs to, so no row of these tools is shown, a
 * refused one included.
 */
export function isSkillChangeToolName(toolName: string): boolean {
  return SKILL_CHANGE_TOOLS.has(traycerToolName(toolName));
}

/** Whether a tool call settled what waited on a skill, under any spelling. */
export function isSkillSettlingToolName(toolName: string): boolean {
  return SETTLING_TOOLS.has(traycerToolName(toolName));
}
