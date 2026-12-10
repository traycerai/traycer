import { isTraycerBrowserReplToolName } from "@traycer/protocol/host/agent/gui/browser-tools";

/**
 * The name a generic tool row draws for a call. A subagent card's header line
 * reads it too, so the card names its latest tool exactly as its child list
 * does.
 */
export function genericToolRowName(toolName: string): string {
  return isTraycerBrowserReplToolName(toolName) ? "Browser" : toolName;
}
