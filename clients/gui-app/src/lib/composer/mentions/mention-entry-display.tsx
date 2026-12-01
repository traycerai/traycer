import {
  Bot,
  Files,
  Folder,
  FolderGit2,
  GitBranch,
  Globe2,
  Layers,
  type LucideIcon,
} from "lucide-react";
import type { ReactElement } from "react";
import { MaterialFileIcon } from "@/components/material-file-icon";
import {
  EpicArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { BrowserFavicon } from "@/components/epic-canvas/browser-favicon";
import { browserTabFaviconUrl } from "@/lib/browser-view/browser-tab-display";
import { EPIC_NODE_ICONS } from "@/lib/artifacts/node-display";
import type {
  BrowserTabMentionEntry,
  MentionPreview,
  MentionSuggestionEntry,
  WorkspaceEntry,
} from "@/lib/composer/types";
import { dirnameOfPath, mentionPathTree } from "@/lib/path";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import { NamedBotAvatar } from "@/components/bots/bot-avatars";
import { TracyGlyph } from "@/components/bots/tracy-glyph";

/**
 * Row-display mapping for @mention suggestion entries: the picker's
 * detail/description text, full preview payload, and icon, derived per
 * entry kind. Extracted out of `providers.tsx` (provider registration +
 * routing) to keep that file focused - `suggestionEntry` there is the only
 * caller.
 */
export const MENU_ICON_CLASS = "size-4 shrink-0 text-muted-foreground";
const NODE_ROW_ICON_CLASS = "size-4 shrink-0";

export function detailForSuggestion(entry: MentionSuggestionEntry): string {
  if (entry.kind === "file" || entry.kind === "folder") {
    return dirnameOfPath(entry.relPath);
  }
  // Agent rows are always current-Task, so the epic title the artifact rows use
  // here carries no signal; the row renders its last-activity time as a
  // separate trailing element instead.
  if (entry.kind === "epic-chat") return "";
  // Two shells started in the same Task routinely share a title; the working
  // directory is what tells them apart.
  if (entry.kind === "epic-terminal") return entry.cwd;
  if (entry.kind === "epic-artifact") return entry.epicTitle;
  // The row's trailing subtitle for a browser tab is its url, per the design.
  if (entry.kind === "browser-tab") return entry.url;
  return "";
}

export function descriptionForSuggestion(
  entry: MentionSuggestionEntry,
): string {
  if (entry.kind === "epic-artifact" && entry.description === entry.epicTitle) {
    return "";
  }
  if (entry.kind === "epic-chat" && entry.description === entry.epicTitle) {
    return "";
  }
  // A browser tab carries no separate `description` field - the row's detail
  // slot already shows the url (see `detailForSuggestion`), so the picker's
  // description slot stays empty rather than repeating it. The one thing it
  // does say is that a tab on another host attaches a snapshot, not a handle
  // the agent can drive - naming the host, since that is
  // the whole reason the row behaves differently.
  if (entry.kind === "browser-tab") {
    return entry.contextOnly
      ? `Snapshot from ${hostNameFromLabel(entry.hostLabel, entry.hostId)}`
      : "";
  }
  return entry.description;
}

export function previewForSuggestion(
  entry: MentionSuggestionEntry,
): MentionPreview | null {
  switch (entry.kind) {
    case "file":
    case "folder":
      return {
        kind: "path",
        tree: mentionPathTree(entry.relPath, entry.kind === "file"),
        footer: { text: entry.absolutePath, mono: true },
      };
    case "worktree":
      return {
        kind: "path",
        tree: mentionPathTree(entry.worktreePath, false),
        footer:
          entry.branch === null ? null : { text: entry.branch, mono: false },
      };
    case "git":
      return previewForGitSuggestion(entry);
    case "epic":
      return {
        kind: "text",
        primary: entry.label,
        secondary: null,
        mono: false,
      };
    case "epic-artifact":
      return {
        kind: "text",
        primary: entry.label,
        secondary: entry.epicTitle,
        mono: false,
      };
    case "epic-chat":
      return {
        kind: "text",
        primary: entry.label,
        secondary: null,
        mono: false,
      };
    case "epic-terminal":
      // The title heads the row already; the panel spends its space on the
      // full working directory, which the row can only show truncated.
      return {
        kind: "path",
        tree: mentionPathTree(entry.cwd, false),
        footer: null,
      };
    case "browser-tab":
      return {
        kind: "text",
        primary: entry.label,
        secondary: entry.url,
        mono: false,
      };
    case "bot":
      return {
        kind: "text",
        primary: entry.label,
        secondary: entry.description,
        mono: false,
      };
  }
}

function previewForGitSuggestion(
  entry: Extract<WorkspaceEntry, { kind: "git" }>,
): MentionPreview | null {
  switch (entry.gitType) {
    case "against_uncommitted_changes":
      return null;
    case "against_branch":
      return {
        kind: "text",
        primary: entry.branchName,
        secondary: null,
        mono: true,
      };
    case "against_commit":
      return {
        kind: "text",
        primary: entry.commitHash,
        secondary: commitSubjectFromLabel(entry.label),
        mono: true,
      };
  }
}

/**
 * The host bakes a commit row's label as `${shortHash} ${subject}` (see
 * `buildGitCommitSuggestion`) with no separate subject field over the wire;
 * strip the leading short-hash token to recover the subject for the preview.
 */
function commitSubjectFromLabel(label: string): string {
  const spaceIndex = label.indexOf(" ");
  return spaceIndex === -1 ? "" : label.slice(spaceIndex + 1);
}

export function iconForSuggestion(entry: MentionSuggestionEntry): ReactElement {
  switch (entry.kind) {
    case "file":
      return <MaterialFileIcon filename={entry.relPath} className="size-4" />;
    case "folder":
      return folderIcon();
    case "worktree":
      return worktreeIcon();
    case "git":
      return gitIcon();
    case "epic":
      return epicIcon();
    // A node row draws its node the way the sidebar does, tinted by kind. The
    // category icons (`agentCategoryIcon` and its siblings) stay muted, since
    // a category is not a node.
    case "epic-artifact":
      return (
        <EpicArtifactIcon
          epicId={entry.epicId}
          artifactId={entry.artifactId}
          kind={entry.artifactType}
          className={NODE_ROW_ICON_CLASS}
        />
      );
    case "epic-chat":
      return <StaticEpicNodeIcon type="chat" className={NODE_ROW_ICON_CLASS} />;
    case "epic-terminal":
      return (
        <StaticEpicNodeIcon type="terminal" className={NODE_ROW_ICON_CLASS} />
      );
    case "browser-tab":
      return browserTabRowIcon(entry);
    case "bot":
      return <NamedBotAvatar botId={entry.botId} size="xs" />;
  }
}

/**
 * Live favicon for a browser-tab row - `useMaybeBrowserSessionsContext()` is
 * not needed here (unlike the composer chip's decorator): the entry is
 * already sourced from that same live context, so its `url` is current for
 * as long as the row is on screen. Falls back to `Globe2` when the tab has
 * no resolvable http(s) favicon or the image fails to load.
 */
function browserTabRowIcon(entry: BrowserTabMentionEntry): ReactElement {
  return (
    <BrowserFavicon
      faviconUrl={browserTabFaviconUrl(entry.url)}
      isolated={false}
      className={MENU_ICON_CLASS}
    />
  );
}

/** Icon for the **Agents** mention category. */
export function agentCategoryIcon(): ReactElement {
  return <Bot className={MENU_ICON_CLASS} aria-hidden />;
}

/** Icon for the **Terminals** mention category and its rows. */
export function terminalCategoryIcon(): ReactElement {
  const Icon: LucideIcon = EPIC_NODE_ICONS.terminal;
  return <Icon className={MENU_ICON_CLASS} aria-hidden />;
}

/** Icon for the **Tracy** mention category: Tracy as a kind, no one bot's. */
export function botCategoryIcon(): ReactElement {
  return <TracyGlyph size="xs" className="text-muted-foreground" />;
}

/** Icon for the **Browser** mention category itself (not its rows, which favicon). */
export function browserTabCategoryIcon(): ReactElement {
  return <Globe2 className={MENU_ICON_CLASS} aria-hidden />;
}

export function folderIcon(): ReactElement {
  return <Folder className={MENU_ICON_CLASS} aria-hidden />;
}

export function gitIcon(): ReactElement {
  return <GitBranch className={MENU_ICON_CLASS} aria-hidden />;
}

export function worktreeIcon(): ReactElement {
  return <FolderGit2 className={MENU_ICON_CLASS} aria-hidden />;
}

export function epicIcon(): ReactElement {
  return <Layers className={MENU_ICON_CLASS} aria-hidden />;
}

export function artifactsIcon(): ReactElement {
  return <Files className={MENU_ICON_CLASS} aria-hidden />;
}
