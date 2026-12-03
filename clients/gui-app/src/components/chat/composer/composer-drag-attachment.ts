import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  artifactMentionContextType,
  type EntityMentionContextType,
} from "@traycer/protocol/common/composer-mention-attrs";
import { epicArtifactMentionToken } from "@traycer/protocol/host/epic/unary-schemas";
import {
  ACTIVE_AGENT_DND_TYPE,
  ARTIFACT_TAB_DND_TYPE,
  BROWSER_TILE_DND_TYPE,
  CHAT_ARTIFACT_DND_TYPE,
  GIT_DIFF_TILE_DND_TYPE,
  LEFT_PANEL_RAIL_ITEM_DND_TYPE,
  MANAGED_COMMAND_OUTPUT_DND_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  SIMULATOR_TILE_DND_TYPE,
  TASK_PANEL_CHAT_DND_TYPE,
  TERMINAL_TILE_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  WORKSPACE_FOLDER_DND_TYPE,
  type EpicCanvasDragSourceData,
  type EpicCanvasTaskPanelChatDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { chatDisplayTitle } from "@/lib/display-title";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { mentionPathFields } from "@/lib/composer/mentions/search-path-suggestions";
import type {
  EntityMentionAttachment,
  FileMentionAttachment,
  MentionAttachment,
  PathKind,
} from "@/lib/composer/types";
import { epicTreeRecordForNodeId } from "@/lib/epic-selectors";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { getBasename } from "@/lib/path/cross-platform-path";

/** The tree node kinds a composer accepts as a drop: chats, agents, artifacts. */
type EntityNodeKind = "chat" | "terminal-agent" | EpicArtifactKind;

function entityMentionAttachment(args: {
  readonly nodeKind: EntityNodeKind;
  readonly epicId: string;
  readonly entityId: string;
  readonly label: string;
  readonly description: string;
}): EntityMentionAttachment {
  let artifactType: EpicArtifactKind | null;
  let contextType: EntityMentionContextType;
  let path: string;
  if (args.nodeKind === "chat" || args.nodeKind === "terminal-agent") {
    artifactType = null;
    contextType = args.nodeKind;
    path = `${args.nodeKind}:${args.epicId}/${args.entityId}`;
  } else {
    artifactType = args.nodeKind;
    contextType = artifactMentionContextType(args.nodeKind);
    path = epicArtifactMentionToken(args.nodeKind, args.epicId, args.entityId);
  }
  return {
    kind: "mention",
    contextType,
    path,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: args.label,
    description: args.description,
    epicId: args.epicId,
    artifactId: artifactType === null ? null : args.entityId,
    artifactType,
    chatId: args.nodeKind === "chat" ? args.entityId : null,
    terminalAgentId: args.nodeKind === "terminal-agent" ? args.entityId : null,
    // Terminals are not draggable into a composer - the tree drag sources are
    // chats, terminal agents, and artifacts.
    terminalId: null,
    botId: null,
    botTrunkChatId: null,
    status: null,
  };
}

function epicTitle(epicId: string): string {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return "";
  return taskMentionTitleFromRawTitle(handle.store.getState().epic.title);
}

function sidebarNodeMention(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof SIDEBAR_NODE_DND_TYPE }
  >,
  targetHostId: string,
): MentionAttachment | null {
  if (source.hostId !== targetHostId) return null;
  const handle = getOpenEpicRegistry().peek(source.epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  const record = epicTreeRecordForNodeId(state, source.nodeId, source.hostId);
  if (record === null || record.hostId !== source.hostId) return null;
  if (
    record.type === "terminal-agent" &&
    Object.hasOwn(state.tuiAgents.byId, source.nodeId) &&
    state.tuiAgents.byId[source.nodeId].harnessId === "cursor"
  ) {
    return null;
  }
  if (
    record.type !== "chat" &&
    record.type !== "terminal-agent" &&
    !isEpicArtifactKind(record.type)
  )
    return null;
  return entityMentionAttachment({
    nodeKind: record.type,
    epicId: source.epicId,
    entityId: record.id,
    label: record.name,
    description: taskMentionTitleFromRawTitle(state.epic.title),
  });
}

function pathMentionAttachment(args: {
  readonly pathKind: PathKind;
  readonly workspacePath: string;
  readonly relPath: string;
  readonly label: string;
}): FileMentionAttachment {
  const fields = mentionPathFields(
    args.workspacePath,
    args.relPath,
    args.pathKind,
  );
  return {
    kind: "mention",
    contextType: args.pathKind,
    path: fields.relPath,
    pathKind: args.pathKind,
    relPath: fields.relPath,
    absolutePath: fields.absolutePath,
    workspacePath: args.workspacePath,
    label: args.label,
    description: fields.description,
  };
}

function gitDiffMention(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof GIT_DIFF_TILE_DND_TYPE }
  >,
  targetHostId: string,
): MentionAttachment | null {
  if (source.tile.hostId !== targetHostId || source.tile.diff.kind !== "file") {
    return null;
  }
  return pathMentionAttachment({
    pathKind: "file",
    workspacePath: source.tile.diff.runningDir,
    relPath: source.tile.diff.filePath,
    label: getBasename(source.tile.diff.filePath),
  });
}

function activeAgentMention(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof ACTIVE_AGENT_DND_TYPE }
  >,
  targetHostId: string,
): MentionAttachment | null {
  if (
    source.agent.hostId !== targetHostId ||
    source.agent.harnessId === "cursor"
  ) {
    return null;
  }
  return entityMentionAttachment({
    nodeKind: source.agent.type,
    epicId: source.epicId,
    entityId: source.agent.id,
    label: source.agent.name,
    description: epicTitle(source.epicId),
  });
}

function chatArtifactMention(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof CHAT_ARTIFACT_DND_TYPE }
  >,
  targetHostId: string,
): MentionAttachment | null {
  if (!isEpicArtifactKind(source.artifact.type)) return null;
  if (source.artifact.hostId !== targetHostId) return null;
  return entityMentionAttachment({
    nodeKind: source.artifact.type,
    epicId: source.epicId,
    entityId: source.artifact.id,
    label: source.artifact.name,
    description: epicTitle(source.epicId),
  });
}

/**
 * A task panel's bot or thread row, resolved again at the drop: the record as
 * the store holds it now, mentioned only while it is still the viewer's own
 * chat, of the owner and on the host the row named at drag start, and on the
 * composer's host. A chat deleted since is gone from the store, so no
 * mention; an archived one is still the same chat, so it is mentioned. The
 * title is the record's current one.
 */
function taskPanelChatMention(
  source: EpicCanvasTaskPanelChatDragData,
  targetHostId: string,
): MentionAttachment | null {
  const handle = getOpenEpicRegistry().peek(source.epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  if (!Object.hasOwn(state.chats.byId, source.chatId)) return null;
  const record = state.chats.byId[source.chatId];
  if (!record.ownedByViewer || record.userId !== source.ownerUserId) {
    return null;
  }
  // A row that names no host is the session's, as the panel drew it.
  const recordHostId = record.hostId ?? getEpicSessionHandleHostId(handle);
  if (recordHostId !== source.hostId || recordHostId !== targetHostId) {
    return null;
  }
  return entityMentionAttachment({
    nodeKind: "chat",
    epicId: source.epicId,
    entityId: record.id,
    label: chatDisplayTitle({ title: record.title, firstUserMessage: null }),
    description: taskMentionTitleFromRawTitle(state.epic.title),
  });
}

function unreachableDragSource(source: never): null {
  void source;
  return null;
}

/** Convert a root-DnD source into the same attachment shape inserted by @. */
export function mentionAttachmentFromDragSource(
  source: EpicCanvasDragSourceData,
  targetHostId: string,
): MentionAttachment | null {
  switch (source.kind) {
    case SIDEBAR_NODE_DND_TYPE:
      return sidebarNodeMention(source, targetHostId);
    case WORKSPACE_FILE_DND_TYPE:
      if (source.ref.hostId !== targetHostId) return null;
      return pathMentionAttachment({
        pathKind: "file",
        workspacePath: source.ref.workspacePath,
        relPath: source.ref.filePath,
        label: source.ref.name,
      });
    case WORKSPACE_FOLDER_DND_TYPE:
      if (source.hostId !== targetHostId) return null;
      return pathMentionAttachment({
        pathKind: "folder",
        workspacePath: source.workspacePath,
        relPath: source.folderPath,
        label: source.name,
      });
    case GIT_DIFF_TILE_DND_TYPE:
      return gitDiffMention(source, targetHostId);
    case CHAT_ARTIFACT_DND_TYPE:
      return chatArtifactMention(source, targetHostId);
    case ACTIVE_AGENT_DND_TYPE:
      return activeAgentMention(source, targetHostId);
    case TASK_PANEL_CHAT_DND_TYPE:
      return taskPanelChatMention(source, targetHostId);
    case ARTIFACT_TAB_DND_TYPE:
    case BROWSER_TILE_DND_TYPE:
    case SIMULATOR_TILE_DND_TYPE:
    case TERMINAL_TILE_DND_TYPE:
    case MANAGED_COMMAND_OUTPUT_DND_TYPE:
    case LEFT_PANEL_RAIL_ITEM_DND_TYPE:
      // Tabs, raw terminals, simulators, shell rows, and panel chrome are not
      // message context. A shell's output reaches the agent through the host's own
      // delivery, so mentioning the window would be a second, weaker path to
      // the same bytes.
      return null;
    default:
      return unreachableDragSource(source);
  }
}
