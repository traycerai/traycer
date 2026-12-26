import { traycerToolName } from "@traycer/protocol/host/agent/gui/traycer-tool-name";

/** Whether a tool call is a bot's own call of the tool that messages the person. */
export function isPersonReplyToolName(toolName: string): boolean {
  return traycerToolName(toolName) === "traycer_reply";
}
