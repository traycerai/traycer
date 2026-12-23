/** How harnesses prefix the name of a tool from the Traycer server. */
const TRAYCER_SERVER_PREFIX = /^(mcp__traycer_a2a__|traycer_a2a(__|[/._]))/;

/**
 * A Traycer tool's own name under any spelling a harness reports it by: bare,
 * or behind the Traycer server's prefix. Any other name is returned as it is,
 * another server's tool of the same name included.
 */
export function traycerToolName(toolName: string): string {
  return toolName.replace(TRAYCER_SERVER_PREFIX, "");
}

/** Whether a tool call is a bot's own call of the tool that messages the person. */
export function isPersonReplyToolName(toolName: string): boolean {
  return traycerToolName(toolName) === "traycer_reply";
}
