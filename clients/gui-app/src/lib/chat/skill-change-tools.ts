const SKILL_CHANGE_TOOLS: ReadonlySet<string> = new Set([
  "traycer_save_skill",
  "traycer_delete_skill",
  "traycer_restore_skill",
  "traycer_reconcile_skill",
]);

/**
 * Whether a tool call is an agent's own call of a tool that changes a skill,
 * under any spelling a harness reports it by. The chat shows such a change as
 * the card the host writes for it, never as the call's row: the host cannot
 * tell which row a card belongs to, so no row of these tools is shown, a
 * refused one included.
 */
export function isSkillChangeToolName(toolName: string): boolean {
  const bare = toolName.replace(
    /^(mcp__traycer_a2a__|traycer_a2a(__|[/._]))/,
    "",
  );
  return SKILL_CHANGE_TOOLS.has(bare);
}
