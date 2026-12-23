import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { typedCommand } from "@traycer/protocol/host/agent/gui/shell-invocation";
import { isTraycerBrowserReplToolName } from "@traycer/protocol/host/agent/gui/browser-tools";
import {
  isAbsolutePath,
  lastSeparatorIndex,
  rootLengthOf,
} from "@traycer/protocol/host/agent/gui/path-display";
import type { ToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";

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

/** Detail fields that hold one path, whichever tool sent them. */
const PATH_KEYS: ReadonlySet<string> = new Set([
  "path",
  "filePath",
  "file_path",
  "absolute_path",
  "notebook_path",
  "file",
  "directory",
  "dir",
]);

/**
 * Whether a tool row's title is a path the call was given, with or without the
 * line range a file read adds. Any other title (a search, a message, a
 * pattern) can hold a path too, but its text is not the row's to shorten.
 */
export function isPathTitle(
  title: string | null,
  detail: ToolInputDetail | null,
): boolean {
  if (title === null || detail === null || detail.kind !== "fields") {
    return false;
  }
  return detail.entries.some(
    ({ key, value }) =>
      PATH_KEYS.has(key) &&
      value.length > 0 &&
      title.startsWith(value) &&
      /^(:\d+(-\d+)?)?$/.test(title.slice(value.length)),
  );
}

/**
 * How many characters of `path` a row can leave out of sight: the workspace
 * folder it is under. With several folders enough of that folder's own path
 * stays to tell it from the others. 0 where the path is under none of them.
 */
export function hiddenPathPrefixLength(
  path: string,
  roots: ReadonlyArray<string>,
): number {
  const folders = [...new Set(roots.map(withoutTrailingSeparator))].toSorted(
    (left, right) => right.length - left.length,
  );
  const root = folders.find((folder) => isInside(path, folder));
  if (root === undefined) return 0;
  const others = folders.filter((folder) => folder !== root);
  if (others.length === 0) return root.length + 1;
  let shownFrom = root.length;
  let shown: string;
  do {
    shownFrom = lastSeparatorIndex(root.slice(0, shownFrom));
    if (shownFrom < rootLengthOf(root) - 1) return 0;
    shown = comparable(root.slice(shownFrom), root);
  } while (others.some((other) => comparable(other, other).endsWith(shown)));
  return shownFrom + 1;
}

function isInside(path: string, folder: string): boolean {
  // A bare `/` or `C:\`, cut to `` or `C:`, is not a folder worth leaving out.
  if (!isAbsolutePath(folder)) return false;
  const inside = path.slice(folder.length + 1);
  const separators = isWindowsPath(folder) ? /[\\/]/ : /\//;
  return (
    comparable(path.slice(0, folder.length), folder) ===
      comparable(folder, folder) &&
    separators.test(path.charAt(folder.length)) &&
    inside.length > 0 &&
    // `..` can lead back out of the folder.
    !inside.split(separators).includes("..")
  );
}

/** Windows paths match in any case and with either separator; others exactly. */
function comparable(text: string, folder: string): string {
  return isWindowsPath(folder)
    ? text.replaceAll("\\", "/").toLowerCase()
    : text;
}

function isWindowsPath(path: string): boolean {
  return rootLengthOf(path) > 1;
}

function withoutTrailingSeparator(root: string): string {
  return root.replace(isWindowsPath(root) ? /[\\/]+$/ : /\/+$/, "");
}
