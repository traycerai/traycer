import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { isTraycerBrowserReplToolName } from "@traycer/protocol/host/agent/gui/browser-tools";

/**
 * The name a generic tool row draws for a call. A subagent card's header line
 * reads it too, so the card names its latest tool exactly as its child list
 * does.
 */
export function genericToolRowName(toolName: string): string {
  return isTraycerBrowserReplToolName(toolName)
    ? "Browser"
    : bareToolName(toolName);
}

/** The first non-empty line of `text`, trimmed; null when there is none. */
export function firstLineOf(text: string | null): string | null {
  const line = text?.trim().split("\n", 1)[0]?.trim() ?? "";
  return line.length === 0 ? null : line;
}
