import {
  Bot,
  BotMessageSquare,
  Files,
  Folder,
  FolderGit2,
  GitBranch,
  Globe2,
  Layers,
  Monitor,
  type LucideIcon,
} from "lucide-react";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import type { ReactElement } from "react";
import { MaterialFileIcon } from "@/components/material-file-icon";
import {
  EpicArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { BrowserFavicon } from "@/components/epic-canvas/browser-favicon";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { isAnyAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { EPIC_NODE_ICONS } from "@/lib/artifacts/node-display";
import type {
  EpicChatMentionEntry,
  MentionPreview,
  MentionSuggestionEntry,
  WorkspaceEntry,
} from "@/lib/composer/types";
import { dirnameOfPath, mentionPathTree } from "@/lib/path";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";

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
    // category icons (`workerCategoryIcon` and its siblings) stay muted, since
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
    // A bot, thread or agent wears the mark its tab does.
    case "epic-chat":
      if (isAnyAssistantTaskId(entry.epicId)) {
        return <TracyGlyph size="xs" className={NODE_ROW_ICON_CLASS} />;
      }
      return (
        <TaskChatMark
          chat={{ chatId: entry.chatId, ownerUserId: null, hostId: null }}
          className={NODE_ROW_ICON_CLASS}
          fallback={cloudChatMark(entry)}
        />
      );
    case "epic-terminal":
      return (
        <StaticEpicNodeIcon type="terminal" className={NODE_ROW_ICON_CLASS} />
      );
    case "browser-tab":
      return <BrowserFavicon isolated={false} className={MENU_ICON_CLASS} />;
  }
}

/** The mark of a chat the open task does not record, as the Bots tab draws it. */
function cloudChatMark(entry: EpicChatMentionEntry): ReactElement {
  switch (entry.cloudRole) {
    case "bot":
      return (
        <BotMascot
          chatId={entry.chatId}
          appearance={null}
          taskId={entry.epicId}
          size="xs"
        />
      );
    case "thread":
      return <ThreadMark className={NODE_ROW_ICON_CLASS} />;
    case null:
      return <StaticEpicNodeIcon type="chat" className={NODE_ROW_ICON_CLASS} />;
  }
}

/** Icon for the **Workers** mention category: the mark a worker wears. */
export function workerCategoryIcon(): ReactElement {
  return <BotMessageSquare className={MENU_ICON_CLASS} aria-hidden />;
}

/** Icon for the **Bots** mention category: the task panel's Bots tab icon. */
export function botCategoryIcon(): ReactElement {
  return <Bot className={MENU_ICON_CLASS} aria-hidden />;
}

/** Icon for the **Hosts** mention category and its rows. */
export function hostCategoryIcon(): ReactElement {
  return <Monitor className={MENU_ICON_CLASS} aria-hidden />;
}

/** Icon for the **Threads** mention category. */
export function threadCategoryIcon(): ReactElement {
  return <ThreadGlyph className={MENU_ICON_CLASS} aria-hidden />;
}

/** Icon for the **Terminals** mention category and its rows. */
export function terminalCategoryIcon(): ReactElement {
  const Icon: LucideIcon = EPIC_NODE_ICONS.terminal;
  return <Icon className={MENU_ICON_CLASS} aria-hidden />;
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
