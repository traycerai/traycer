import { Fragment, type ReactElement } from "react";
import type {
  MentionPreview,
  MentionSuggestionEntry,
} from "@/lib/composer/types";
import { dirnameOfPath } from "@/lib/path";

/**
 * Stands in for `@/lib/composer/mentions/mention-entry-display`, which draws
 * the shared mention menu's icons with the web app's components. Metro
 * resolves that module to this one. The native menu picks its own symbols and
 * has no preview pane, so only the words are kept.
 */
export const MENU_ICON_CLASS = "";

const NO_ICON = <Fragment />;
const noIcon = (): ReactElement => NO_ICON;

export {
  noIcon as artifactsIcon,
  noIcon as botCategoryIcon,
  noIcon as browserTabCategoryIcon,
  noIcon as epicIcon,
  noIcon as folderIcon,
  noIcon as gitIcon,
  noIcon as hostCategoryIcon,
  noIcon as terminalCategoryIcon,
  noIcon as threadCategoryIcon,
  noIcon as workerCategoryIcon,
  noIcon as worktreeIcon,
};

export function iconForSuggestion(
  _entry: MentionSuggestionEntry,
): ReactElement {
  return NO_ICON;
}

export function previewForSuggestion(
  _entry: MentionSuggestionEntry,
): MentionPreview | null {
  return null;
}

export function detailForSuggestion(entry: MentionSuggestionEntry): string {
  switch (entry.kind) {
    case "file":
    case "folder":
      return dirnameOfPath(entry.relPath);
    case "epic-terminal":
      return entry.cwd;
    case "epic-artifact":
      return entry.epicTitle;
    case "browser-tab":
      return entry.url;
    default:
      return "";
  }
}

export function descriptionForSuggestion(
  entry: MentionSuggestionEntry,
): string {
  if (entry.kind === "browser-tab")
    return entry.contextOnly
      ? `Snapshot from ${entry.hostLabel ?? "another computer"}`
      : "";
  if (
    (entry.kind === "epic-artifact" || entry.kind === "epic-chat") &&
    entry.description === entry.epicTitle
  )
    return "";
  return entry.description;
}
