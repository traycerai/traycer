import { readChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { artifactMentionContextType } from "@traycer/protocol/common/composer-mention-attrs";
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
import { taskChatMentionEntry } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { currentEpicArtifactMentionEntry } from "@/components/chat/composer/picker/use-mention-items";
import { mentionAttachmentFromSuggestion } from "@/lib/composer/mentions/attachments";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { mentionPathFields } from "@/lib/composer/mentions/search-path-suggestions";
import type {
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  WORKSPACE_FILE_TAB_KIND,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * The message box a drop lands on: the host its chat runs on, and the chat
 * itself (`null` for a box with no chat yet).
 */
export interface ComposerMentionDropBox {
  readonly hostId: string;
  readonly chatId: string | null;
}

/**
 * An artifact the task's store holds, as the @-menu lists it. One it does
 * not hold (a chip in a message, say, for an artifact this window has not
 * loaded) keeps the name the source carries.
 */
function artifactMention(
  epicId: string,
  artifact: {
    readonly id: string;
    readonly type: EpicArtifactKind;
    readonly name: string;
  },
): MentionAttachment | null {
  const handle = getOpenEpicRegistry().peek(epicId);
  const state = handle === null ? null : handle.store.getState();
  if (state !== null && Object.hasOwn(state.artifacts.byId, artifact.id)) {
    return mentionAttachmentFromSuggestion(
      currentEpicArtifactMentionEntry(
        state.artifacts.byId[artifact.id],
        epicId,
        state.epic.title,
      ),
    );
  }
  return {
    kind: "mention",
    contextType: artifactMentionContextType(artifact.type),
    path: epicArtifactMentionToken(artifact.type, epicId, artifact.id),
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: artifact.name,
    description:
      state === null ? "" : taskMentionTitleFromRawTitle(state.epic.title),
    epicId,
    artifactId: artifact.id,
    artifactType: artifact.type,
    chatId: null,
    terminalAgentId: null,
    terminalId: null,
    botId: null,
    botTrunkChatId: null,
    status: null,
  };
}

/**
 * A chat of the task, as the @-menu of the target's box names it. `null`
 * where that menu does not offer it: the box's own chat, and its own bot.
 */
function chatMention(
  epicId: string,
  chatId: string,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  const entry = taskChatMentionEntry({
    state,
    epicId,
    epicTitle: taskMentionTitleFromRawTitle(state.epic.title),
    chatId,
    currentChatId: target.chatId,
  });
  return entry === null ? null : mentionAttachmentFromSuggestion(entry);
}

function sidebarNodeMention(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof SIDEBAR_NODE_DND_TYPE }
  >,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  if (source.hostId !== target.hostId) return null;
  const handle = getOpenEpicRegistry().peek(source.epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  const record = epicTreeRecordForNodeId(state, source.nodeId, source.hostId);
  if (record === null || record.hostId !== source.hostId) return null;
  if (record.type === "chat") {
    return chatMention(source.epicId, record.id, target);
  }
  if (!isEpicArtifactKind(record.type)) return null;
  return artifactMention(source.epicId, {
    id: record.id,
    type: record.type,
    name: record.name,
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
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  if (source.agent.hostId !== target.hostId) return null;
  return chatMention(source.epicId, source.agent.id, target);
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
  return artifactMention(source.epicId, {
    id: source.artifact.id,
    type: source.artifact.type,
    name: source.artifact.name,
  });
}

type CanvasTabDragData = Extract<
  EpicCanvasDragSourceData,
  { readonly kind: typeof ARTIFACT_TAB_DND_TYPE }
>;

function canvasTabTile(source: CanvasTabDragData): EpicCanvasTileRef | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[source.viewTabId];
  return canvas?.tilesByInstanceId[source.tabId] ?? null;
}

/**
 * Whether `source` is the tab of the box's own chat. A box takes that drop
 * and does nothing with it: the tab is neither mentioned nor moved, since a
 * person aiming at their own box means neither.
 */
export function isOwnChatTab(
  source: EpicCanvasDragSourceData,
  box: ComposerMentionDropBox,
): boolean {
  if (source.kind !== ARTIFACT_TAB_DND_TYPE || box.chatId === null) {
    return false;
  }
  const ref = canvasTabTile(source);
  return ref !== null && ref.type === "chat" && ref.id === box.chatId;
}

/**
 * A tab of the canvas: the chat, artifact or workspace file it shows, on the
 * box's host. A tab of anything else (a terminal, a browser, a diff, a pull
 * request) is not message context.
 */
function canvasTabMention(
  source: CanvasTabDragData,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  const ref = canvasTabTile(source);
  if (ref === null) return null;
  switch (ref.type) {
    case WORKSPACE_FILE_TAB_KIND:
      if (ref.hostId !== target.hostId) return null;
      return pathMentionAttachment({
        pathKind: "file",
        workspacePath: ref.workspacePath,
        relPath: ref.filePath,
        label: ref.name,
      });
    case "chat":
      if (ref.hostId !== target.hostId) return null;
      return chatMention(source.epicId, ref.id, target);
    case "spec":
    case "ticket":
    case "story":
    case "review":
    case "html":
    case "canvas":
    case "file":
      if (ref.hostId !== target.hostId) return null;
      return artifactMention(source.epicId, {
        id: ref.id,
        type: ref.type,
        name: ref.name,
      });
    default:
      return null;
  }
}

/**
 * A task panel's bot or thread row, resolved again at the drop: the record as
 * the store holds it now, mentioned only while it is still the viewer's own
 * chat, of the owner and on the host the row named at drag start, and on the
 * composer's host. A chat deleted since is gone from the store, so no
 * mention; an archived one is still the same chat, so it is mentioned. A
 * chat read-only or set aside while the task's chats are updated is not
 * mentioned either, though it was writable when the drag started. It is
 * named as the box's @-menu names it now, and refused where that menu does
 * not offer it.
 */
function taskPanelChatMention(
  source: EpicCanvasTaskPanelChatDragData,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  const handle = getOpenEpicRegistry().peek(source.epicId);
  if (handle === null) return null;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, source.chatId)) return null;
  const record = chats[source.chatId];
  if (!record.ownedByViewer || record.userId !== source.ownerUserId) {
    return null;
  }
  // A row that names no host is the session's, as the panel drew it.
  const recordHostId = record.hostId ?? getEpicSessionHandleHostId(handle);
  if (recordHostId !== source.hostId || recordHostId !== target.hostId) {
    return null;
  }
  if (readChatPowers(handle, source.chatId, record.hostId) !== "full") {
    return null;
  }
  return chatMention(source.epicId, record.id, target);
}

function unreachableDragSource(source: never): null {
  void source;
  return null;
}

/**
 * Convert a root-DnD source into the attachment the @-menu of the target's
 * box inserts for the same thing, or `null` where that box takes no drop of
 * it.
 */
export function mentionAttachmentFromDragSource(
  source: EpicCanvasDragSourceData,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  const targetHostId = target.hostId;
  switch (source.kind) {
    case SIDEBAR_NODE_DND_TYPE:
      return sidebarNodeMention(source, target);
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
      return activeAgentMention(source, target);
    case TASK_PANEL_CHAT_DND_TYPE:
      return taskPanelChatMention(source, target);
    case ARTIFACT_TAB_DND_TYPE:
      return canvasTabMention(source, target);
    case BROWSER_TILE_DND_TYPE:
    case SIMULATOR_TILE_DND_TYPE:
    case TERMINAL_TILE_DND_TYPE:
    case MANAGED_COMMAND_OUTPUT_DND_TYPE:
    case LEFT_PANEL_RAIL_ITEM_DND_TYPE:
      // Raw terminals, browsers, simulators, shell rows, and panel chrome are
      // not message context. A shell's output reaches the agent through the
      // host's own delivery, so mentioning the window would be a second,
      // weaker path to the same bytes.
      return null;
    default:
      return unreachableDragSource(source);
  }
}
