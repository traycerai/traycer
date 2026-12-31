import type { WorkspaceMentionGitType } from "@traycer/protocol/host/workspace/unary-schemas";

import { epicArtifactKindSchema, type EpicArtifactKind } from "./registry";
import { DEFAULT_GITHUB_MENTION_HOST } from "./github-mention-host";
import { githubMentionTokenReference } from "./github-mention-identity";

/**
 * Persisted JsonContent mentions have open attributes. Resolve missing
 * paths by chip kind so GUI labels and host transcript previews agree.
 * Reading `attrs.path` alone misses GitHub chips that store only the
 * reference fields. The GUI keeps the encoder `mentionAttrsFromAttachment`
 * alongside its composer.
 *
 * ## The `host/` import above is type-only, and must stay that way
 *
 * A runtime import through host/workspace and host/epic would cycle back
 * to this module via artifactMentionContextType, making Zod initialization
 * depend on import order.
 * Move shared values into common/. Import the wire type to keep GIT_TYPES
 * exhaustive without adding a runtime dependency.
 */

export type PathKind = "file" | "folder";

/**
 * Wire spelling, not a local one: matches `ContextType.BrowserTab` in the
 * json-content serializer. A browser tab is readable but not itself an Agent,
 * so it stays a SIBLING of the entity kinds rather than folding into them -
 * those carry epic-scoped fields a tab has no use for.
 */
export type BrowserTabMentionContextType = "browser-tab";

/**
 * Entity attachments require an epicId. User mentions have none, so the
 * serializer reads their raw attributes for both agent and plain text.
 */
export type EntityMentionContextType =
  | "epic"
  | "chat"
  | "terminal-agent"
  | "terminal"
  | BotMentionContextType
  | ArtifactMentionContextType;

/**
 * A bot, mentioned from an agent chat. Its own literal rather than `chat`: a
 * bot is not an agent of the open task, and its chip opens the bot's channel.
 * `epicId` is the bot's id (a bot's id is its task id), and the chip carries
 * the trunk agent's id too, because an agent cannot list bots.
 */
export type BotMentionContextType = "bot";

/**
 * Wire spelling, not a local one: these strings ARE `ContextType` members in
 * `json-content-serializer.ts`, which reads the mention node's `contextType`
 * attribute straight off the submitted document. Renaming them here would
 * silently stop the serializer recognizing the chip.
 */
export type GithubMentionContextType = "github_pull_request" | "github_issue";

export type FileMentionAttachment = {
  kind: "mention";
  contextType: "file" | "folder";
  path: string;
  pathKind: PathKind;
  relPath: string;
  absolutePath: string | null;
  workspacePath: string | null;
  /**
   * The computer the path is on, and its name then, for one dragged in from
   * the app's own file views; `null` for every other mention.
   */
  hostId: string | null;
  hostName: string | null;
  label: string;
  description: string;
};

export type GitMentionAttachment = {
  kind: "mention";
  contextType: "git";
  path: string;
  pathKind: null;
  relPath: null;
  absolutePath: null;
  workspacePath: string | null;
  label: string;
  description: string;
  gitType: WorkspaceMentionGitType;
  branchName: string | null;
  commitHash: string | null;
};

export type WorktreeMentionAttachment = {
  kind: "mention";
  contextType: "worktree";
  // The worktree's absolute directory; this is what serializes to the agent
  // as `@<path>` since the worktree lives outside the workspace root.
  path: string;
  pathKind: null;
  relPath: null;
  absolutePath: string | null;
  workspacePath: string | null;
  label: string;
  description: string;
  worktreePath: string;
  branch: string | null;
  isMain: boolean;
};

export type EntityMentionAttachment = {
  kind: "mention";
  contextType: EntityMentionContextType;
  path: string;
  pathKind: null;
  relPath: null;
  absolutePath: null;
  workspacePath: null;
  label: string;
  description: string;
  epicId: string;
  artifactId: string | null;
  artifactType: EpicArtifactKind | null;
  chatId: string | null;
  terminalAgentId: string | null;
  /** Session id of a plain terminal mention; null for every other entity. */
  terminalId: string | null;
  /** The bot a bot mention names; null for every other entity. */
  botId: string | null;
  /** The bot's trunk agent; null for every other entity, and when unknown. */
  botTrunkChatId: string | null;
  status: string | number | null;
};

/**
 * A GitHub pull request or issue the composer references.
 *
 * What travels is a STABLE REFERENCE, never inlined content: provider, kind,
 * `org/repo#number`, and the URL. The agent resolves detail with its own tools
 * at read time, exactly as a file mention hands over a path rather than the
 * file's bytes - so the reference cannot go stale between insert and send, and
 * the URL keeps it resolvable where `gh` is not signed in.
 *
 * The field names are the serializer's (`organizationLogin`, `repositoryName`,
 * `issueNumber`, `githubHost`, `url`), because these become the mention node's
 * attributes verbatim and `formatMentionForLLMQuery` reads them by name.
 */
export type GithubMentionAttachment = {
  kind: "mention";
  contextType: GithubMentionContextType;
  /** The entity token: `github-pr:org/repo#123` / `github-issue:org/repo#123`. */
  path: string;
  pathKind: null;
  relPath: null;
  absolutePath: null;
  workspacePath: null;
  label: string;
  description: string;
  githubHost: string;
  organizationLogin: string;
  repositoryName: string;
  issueNumber: number;
  url: string;
};

/**
 * A browser tab chip. `tabId` is the only field that must survive - it is what
 * `page.attachTab({tabId})` resolves - so `path` is DERIVED from it rather than
 * trusted verbatim, and a node carrying a stale `path` still round-trips to the
 * tab its `tabId` names. `label`/`url` are display-only (the live decorator's
 * tooltip fallback once the tab is gone); `description` carries the tab URL,
 * which the sent-message chip renders as its tooltip.
 */
export type BrowserTabMentionAttachment = {
  kind: "mention";
  contextType: BrowserTabMentionContextType;
  path: string;
  pathKind: null;
  relPath: null;
  absolutePath: null;
  workspacePath: null;
  label: string;
  description: string;
  tabId: string;
  sessionId: string;
  url: string;
};

export type HostMentionAttachment = {
  kind: "mention";
  contextType: "host";
  hostId: string;
  path: string;
  pathKind: null;
  relPath: null;
  absolutePath: null;
  workspacePath: null;
  label: string;
  description: string;
};

/**
 * A person's request to change the task's dashboard, on the chip its chat's
 * draft holds. `tabId`, `widgetId` and `copyOf` say what it is about, as
 * `host.factory.dashboard.request` does: a chart has a tab and a widget, a tab
 * no widget, and a new tab neither.
 */
export type DashboardRequestMentionAttachment = {
  kind: "mention";
  contextType: "dashboard-request";
  path: string;
  pathKind: null;
  relPath: null;
  absolutePath: null;
  workspacePath: null;
  label: string;
  description: string;
  epicId: string;
  requestId: string;
  tabId: string | null;
  widgetId: string | null;
  copyOf: string | null;
};

export type MentionAttachment =
  | HostMentionAttachment
  | DashboardRequestMentionAttachment
  | FileMentionAttachment
  | WorktreeMentionAttachment
  | GitMentionAttachment
  | EntityMentionAttachment
  | GithubMentionAttachment
  | BrowserTabMentionAttachment;

/**
 * How an artifact kind is spelled on a mention node's `contextType`.
 *
 * Every kind is its own name except `file`, which that attribute already
 * uses for a workspace path (see {@link PathKind}): the serializer and the
 * host's prompt converter both dispatch on `contextType`, so a file artifact
 * travels as `file-artifact` while its `artifactType` stays the kind.
 */
export type ArtifactMentionContextType =
  | Exclude<EpicArtifactKind, "file">
  | "file-artifact";

/** Same shape and same reason as {@link GIT_TYPES} - a subset would compile. */
const ARTIFACT_MENTION_CONTEXT_TYPES: Readonly<
  Record<EpicArtifactKind, ArtifactMentionContextType>
> = {
  spec: "spec",
  ticket: "ticket",
  story: "story",
  review: "review",
  html: "html",
  canvas: "canvas",
  file: "file-artifact",
};

export function artifactMentionContextType(
  kind: EpicArtifactKind,
): ArtifactMentionContextType {
  return ARTIFACT_MENTION_CONTEXT_TYPES[kind];
}

/** The kind a mention node's `contextType` names, or null for any other chip. */
export function artifactKindFromMentionContextType(
  value: unknown,
): EpicArtifactKind | null {
  return (
    epicArtifactKindSchema.options.find(
      (kind) => ARTIFACT_MENTION_CONTEXT_TYPES[kind] === value,
    ) ?? null
  );
}

/**
 * A record forces every wire enum member to be handled. An array could
 * omit one and silently drop its attachment and plain-text projection.
 */
const GIT_TYPES: Readonly<Record<WorkspaceMentionGitType, true>> = {
  against_uncommitted_changes: true,
  against_branch: true,
  against_commit: true,
};

export function mentionAttachmentFromAttrs(
  attrs: Record<string, unknown> | undefined,
): MentionAttachment | null {
  if (attrs === undefined) return null;

  const contextType = stringValue(attrs.contextType);
  if (contextType === "file" || contextType === "folder") {
    return pathMentionAttachmentFromAttrs(attrs, contextType);
  }
  if (contextType === "worktree") {
    return worktreeMentionAttachmentFromAttrs(attrs);
  }
  if (contextType === "git") {
    return gitMentionAttachmentFromAttrs(attrs);
  }
  if (contextType === "host") {
    const hostId = stringValue(attrs.hostId) ?? stringValue(attrs.id);
    if (hostId === null) return null;
    const label = stringValue(attrs.label) ?? hostId;
    return {
      kind: "mention",
      contextType,
      hostId,
      path: label,
      pathKind: null,
      relPath: null,
      absolutePath: null,
      workspacePath: null,
      label,
      description: stringValue(attrs.description) ?? hostId,
    };
  }
  if (contextType === "browser-tab") {
    return browserTabMentionAttachmentFromAttrs(attrs);
  }
  if (contextType === "dashboard-request") {
    return dashboardRequestMentionAttachmentFromAttrs(attrs);
  }
  if (contextType === "github_pull_request" || contextType === "github_issue") {
    return githubMentionAttachmentFromAttrs(attrs, contextType);
  }
  if (
    contextType === "epic" ||
    contextType === "chat" ||
    contextType === "terminal-agent" ||
    contextType === "terminal" ||
    contextType === "bot"
  ) {
    return entityMentionAttachmentFromAttrs(attrs, contextType);
  }
  if (isArtifactContextType(contextType)) {
    return entityMentionAttachmentFromAttrs(attrs, contextType);
  }
  return null;
}

function pathMentionAttachmentFromAttrs(
  attrs: Record<string, unknown>,
  contextType: PathKind,
): MentionAttachment | null {
  const path =
    stringValue(attrs.path) ??
    stringValue(attrs.relPath) ??
    stringValue(attrs.id);
  if (path === null) return null;

  return {
    kind: "mention",
    contextType,
    path,
    pathKind: pathKindValue(attrs.pathKind) ?? contextType,
    relPath: stringValue(attrs.relPath) ?? path,
    absolutePath: stringValue(attrs.absolutePath),
    workspacePath: stringValue(attrs.workspacePath),
    hostId: stringValue(attrs.hostId),
    hostName: stringValue(attrs.hostName),
    label: stringValue(attrs.label) ?? path,
    description:
      stringValue(attrs.description) ?? stringValue(attrs.absolutePath) ?? path,
  };
}

function worktreeMentionAttachmentFromAttrs(
  attrs: Record<string, unknown>,
): MentionAttachment | null {
  const worktreePath =
    stringValue(attrs.worktreePath) ??
    stringValue(attrs.path) ??
    stringValue(attrs.id);
  if (worktreePath === null) return null;

  return {
    kind: "mention",
    contextType: "worktree",
    path: stringValue(attrs.path) ?? worktreePath,
    pathKind: null,
    relPath: null,
    absolutePath: stringValue(attrs.absolutePath) ?? worktreePath,
    workspacePath: stringValue(attrs.workspacePath),
    label: stringValue(attrs.label) ?? worktreePath,
    description: stringValue(attrs.description) ?? worktreePath,
    worktreePath,
    branch: stringValue(attrs.branch),
    isMain: attrs.isMain === true,
  };
}

function gitMentionAttachmentFromAttrs(
  attrs: Record<string, unknown>,
): MentionAttachment | null {
  const path = stringValue(attrs.path) ?? stringValue(attrs.id);
  const gitType = gitTypeValue(attrs.gitType);
  if (path === null || gitType === null) return null;

  return {
    kind: "mention",
    contextType: "git",
    path,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: stringValue(attrs.workspacePath),
    label: stringValue(attrs.label) ?? path,
    description: stringValue(attrs.description) ?? path,
    gitType,
    branchName: stringValue(attrs.branchName),
    commitHash: stringValue(attrs.commitHash),
  };
}

/**
 * Rebuilds a GitHub chip from its node attributes.
 *
 * A chip with no `organizationLogin`/`repositoryName`/`issueNumber` cannot be
 * turned back into a reference at all - `formatMentionForLLMQuery` would emit
 * `@github-pr:/#` - so it is rejected here and the node falls back to plain
 * text rather than shipping a broken reference to the agent.
 */
function githubMentionAttachmentFromAttrs(
  attrs: Record<string, unknown>,
  contextType: GithubMentionContextType,
): MentionAttachment | null {
  const organizationLogin = stringValue(attrs.organizationLogin);
  const repositoryName = stringValue(attrs.repositoryName);
  const issueNumber = issueNumberValue(attrs.issueNumber);
  if (
    organizationLogin === null ||
    repositoryName === null ||
    issueNumber === null
  ) {
    return null;
  }
  const prefix =
    contextType === "github_pull_request" ? "github-pr" : "github-issue";
  // github.com is the host a node without the field means; see
  // `DEFAULT_GITHUB_MENTION_HOST`.
  const githubHost =
    stringValue(attrs.githubHost) ?? DEFAULT_GITHUB_MENTION_HOST;
  const reference = `${organizationLogin}/${repositoryName}#${issueNumber}`;
  // Rebuild a missing path with the picker's token identity rules.
  const path =
    stringValue(attrs.path) ??
    `${prefix}:${githubMentionTokenReference({
      githubHost,
      owner: organizationLogin,
      repo: repositoryName,
      number: issueNumber,
    })}`;
  return {
    kind: "mention",
    contextType,
    path,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: stringValue(attrs.label) ?? `#${issueNumber}`,
    description: stringValue(attrs.description) ?? reference,
    githubHost,
    organizationLogin,
    repositoryName,
    issueNumber,
    url: stringValue(attrs.url) ?? "",
  };
}

function entityMentionAttachmentFromAttrs(
  attrs: Record<string, unknown>,
  contextType: EntityMentionContextType,
): MentionAttachment | null {
  const epicId = stringValue(attrs.epicId);
  const id = stringValue(attrs.id);
  const path =
    stringValue(attrs.path) ?? entityPathFromAttrs(attrs, contextType);
  if (epicId === null || path === null) return null;

  const artifactType =
    artifactKindValue(attrs.artifactType) ??
    artifactKindFromMentionContextType(contextType);
  return {
    kind: "mention",
    contextType,
    path,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: stringValue(attrs.label) ?? path,
    description: stringValue(attrs.description) ?? path,
    epicId,
    artifactId: isArtifactContextType(contextType)
      ? (stringValue(attrs.artifactId) ?? id)
      : null,
    artifactType,
    chatId: contextType === "chat" ? (stringValue(attrs.chatId) ?? id) : null,
    terminalAgentId:
      contextType === "terminal-agent"
        ? (stringValue(attrs.terminalAgentId) ?? id)
        : null,
    terminalId:
      contextType === "terminal" ? (stringValue(attrs.terminalId) ?? id) : null,
    botId: contextType === "bot" ? (stringValue(attrs.botId) ?? epicId) : null,
    botTrunkChatId:
      contextType === "bot" ? stringValue(attrs.botTrunkChatId) : null,
    status: statusValue(attrs.status),
  };
}

function entityPathFromAttrs(
  attrs: Record<string, unknown>,
  contextType: EntityMentionContextType,
): string | null {
  const epicId = stringValue(attrs.epicId);
  const id = stringValue(attrs.id);
  if (contextType === "epic") return epicId === null ? id : `epic:${epicId}`;
  if (contextType === "bot") {
    const botId = stringValue(attrs.botId) ?? epicId;
    return botId === null ? null : `bot:${botId}`;
  }
  if (id === null || epicId === null) return null;
  return `${contextType}:${epicId}/${id}`;
}

export function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The picker and stored JSON supply numbers. HTML paste uses getAttribute,
 * so accept digit strings too or the pasted chip loses its attachment.
 * Partial parses and fractions could reference a different issue.
 */
function issueNumberValue(value: unknown): number | null {
  // Node decoding bypasses the query parser. Require a positive safe
  // integer on both paths so the reference can identify a catalog entry.
  const direct = numberValue(value);
  if (direct !== null) return positiveIssueNumber(direct);
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  return positiveIssueNumber(Number(value));
}

function positiveIssueNumber(parsed: number): number | null {
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function pathKindValue(value: unknown): PathKind | null {
  return value === "file" || value === "folder" ? value : null;
}

function artifactKindValue(value: unknown): EpicArtifactKind | null {
  const parsed = epicArtifactKindSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function isGitType(value: unknown): value is WorkspaceMentionGitType {
  return typeof value === "string" && Object.hasOwn(GIT_TYPES, value);
}

function gitTypeValue(value: unknown): WorkspaceMentionGitType | null {
  return isGitType(value) ? value : null;
}

/** See {@link BrowserTabMentionAttachment} for why `path` is derived. */
function browserTabMentionAttachmentFromAttrs(
  attrs: Record<string, unknown>,
): MentionAttachment | null {
  const tabId = stringValue(attrs.tabId) ?? stringValue(attrs.id);
  if (tabId === null) return null;
  return {
    kind: "mention",
    contextType: "browser-tab",
    path: `browser-tab:${tabId}`,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: stringValue(attrs.label) ?? "Browser",
    description: stringValue(attrs.description) ?? stringValue(attrs.url) ?? "",
    tabId,
    sessionId: stringValue(attrs.sessionId) ?? "",
    url: stringValue(attrs.url) ?? "",
  };
}

function dashboardRequestMentionAttachmentFromAttrs(
  attrs: Record<string, unknown>,
): MentionAttachment | null {
  const requestId = stringValue(attrs.id);
  const epicId = stringValue(attrs.epicId);
  if (requestId === null || epicId === null) return null;
  const label = stringValue(attrs.label) ?? "Dashboard";
  return {
    kind: "mention",
    contextType: "dashboard-request",
    path: `dashboard-request:${requestId}`,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label,
    description: stringValue(attrs.description) ?? label,
    epicId,
    requestId,
    tabId: stringValue(attrs.tabId),
    widgetId: stringValue(attrs.widgetId),
    copyOf: stringValue(attrs.copyOf),
  };
}

function statusValue(value: unknown): string | number | null {
  if (typeof value === "string" || typeof value === "number") return value;
  return null;
}

function isArtifactContextType(
  value: unknown,
): value is ArtifactMentionContextType {
  return artifactKindFromMentionContextType(value) !== null;
}
