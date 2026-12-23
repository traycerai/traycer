import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { typedCommand } from "@traycer/protocol/host/agent/gui/shell-invocation";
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

/**
 * The command a row names: what the agent typed, without the shell the
 * provider ran it under (`/usr/bin/zsh -lc "…"`).
 */
export function commandRowText(command: string): string {
  return typedCommand("command", { command }) ?? command;
}

interface PathTextPart {
  /** Where the part starts in the text. */
  readonly offset: number;
  readonly text: string;
  /** The folder's own path, which the row leaves out of sight. */
  readonly hidden: boolean;
}

/**
 * `text` cut at each path under one of `roots`, the longest root first. With
 * several folders the folder's name stays in sight, so `config.json` in two of
 * them stays two different labels.
 */
export function splitWorkspacePrefixes(
  text: string,
  roots: ReadonlyArray<string>,
): ReadonlyArray<PathTextPart> {
  const prefixes = roots
    .map((root) => root.replace(/[/\\]+$/, ""))
    .filter((root) => root.length > 0)
    .toSorted((left, right) => right.length - left.length);
  const parts: PathTextPart[] = [];
  let shownFrom = 0;
  let at = 0;
  while (at < text.length) {
    const root = startsPath(text, at)
      ? prefixes.find(
          (prefix) =>
            text.startsWith(prefix, at) &&
            /[/\\]/.test(text[at + prefix.length] ?? ""),
        )
      : undefined;
    if (root === undefined) {
      at += 1;
      continue;
    }
    const leafStart =
      Math.max(root.lastIndexOf("/"), root.lastIndexOf("\\")) + 1;
    const hiddenEnd = at + (prefixes.length > 1 ? leafStart : root.length + 1);
    if (at > shownFrom) {
      parts.push({
        offset: shownFrom,
        text: text.slice(shownFrom, at),
        hidden: false,
      });
    }
    parts.push({ offset: at, text: text.slice(at, hiddenEnd), hidden: true });
    shownFrom = hiddenEnd;
    at += root.length + 1;
  }
  if (shownFrom < text.length) {
    parts.push({
      offset: shownFrom,
      text: text.slice(shownFrom),
      hidden: false,
    });
  }
  return parts;
}

/** Whether a path can begin here: at the start, or after a space, quote or `(`. */
function startsPath(text: string, at: number): boolean {
  return at === 0 || /[\s"'`(=]/.test(text[at - 1] ?? "");
}
