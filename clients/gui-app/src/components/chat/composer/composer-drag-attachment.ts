import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { artifactMentionContextType } from "@traycer/protocol/common/composer-mention-attrs";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { epicArtifactMentionToken } from "@traycer/protocol/host/epic/unary-schemas";
import {
  ACTIVE_AGENT_DND_TYPE,
  ARTIFACT_TAB_DND_TYPE,
  BROWSER_TILE_DND_TYPE,
  CHAT_ARTIFACT_DND_TYPE,
  DIFF_TILE_DND_TYPE,
  LEFT_PANEL_RAIL_ITEM_DND_TYPE,
  MANAGED_COMMAND_OUTPUT_DND_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  SIMULATOR_TILE_DND_TYPE,
  TERMINAL_TILE_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  WORKSPACE_FOLDER_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { readDraggedSidebarArtifact } from "@/components/epic-canvas/dnd/sidebar-index-drag";
import {
  chatMentionableInBox,
  taskChatMentionEntry,
} from "@/components/chat/composer/picker/task-bot-mention-entries";
import {
  currentEpicArtifactMentionEntry,
  type MentionedArtifact,
} from "@/components/chat/composer/picker/use-mention-items";
import { mentionAttachmentFromSuggestion } from "@/lib/composer/mentions/attachments";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { mentionPathFields } from "@/lib/composer/mentions/search-path-suggestions";
import type {
  FileMentionAttachment,
  MentionAttachment,
  PathKind,
} from "@/lib/composer/types";
import { epicTreeRecordForNodeId } from "@/lib/epic-selectors";
import { readHostNameSnapshot } from "@/lib/host/local-host-id-snapshot";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  indexArtifactStatus,
  liveIndexArtifact,
} from "@/stores/epics/artifact-index/pinned-artifact";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  sameChatIdentity,
  taskChatIdentity,
} from "@/components/task-bots/chat-authority";
import { getBasename, isAbsolutePath } from "@/lib/path/cross-platform-path";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { workspaceFileRefFromLinkPath } from "@/components/epic-canvas/workspace-file/workspace-file-link-ref";
import {
  WORKSPACE_FILE_TAB_KIND,
  isGitDiffTileRef,
  isPrDiffTileRef,
  type EpicCanvasTileRef,
  type GitDiffTileRef,
  type PrDiffTileRef,
  type SnapshotDiffTileRef,
  type WorkspaceFileRef,
} from "@/stores/epics/canvas/types";

/**
 * The message box a drop lands on: the host its chat runs on, the chat itself
 * (`null` for a box with no chat yet), and the folders its @-menu offers files
 * from.
 */
export interface ComposerMentionDropBox {
  readonly hostId: string;
  readonly chatId: string | null;
  readonly mentionRoots: ReadonlyArray<string>;
}

/**
 * An artifact the task holds, as the @-menu lists it. One it does not hold (a
 * chip in a message, say, for an artifact this window has not loaded) keeps
 * the name the source carries.
 *
 * An artifact belongs to the task, not to a computer: its source carries the
 * host serving the task, which need not be the one the box's chat runs on, so
 * no host is compared here.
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
  const held = state === null ? null : heldArtifact(epicId, state, artifact.id);
  if (state !== null && held !== null) {
    return mentionAttachmentFromSuggestion(
      currentEpicArtifactMentionEntry(held, epicId, state.epic.title),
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
 * The artifact as the task holds it now: its live pin's row where the task is
 * read through the index lane (a drag reads it at once, so only a pin some
 * surface already holds answers), else its projection.
 */
function heldArtifact(
  epicId: string,
  state: OpenEpicState,
  artifactId: string,
): MentionedArtifact | null {
  const indexSession =
    getEpicSessionController().readArtifactIndexSession(epicId);
  if (indexSession === null) {
    return Object.hasOwn(state.artifacts.byId, artifactId)
      ? state.artifacts.byId[artifactId]
      : null;
  }
  const artifact = liveIndexArtifact(
    readArtifactPin(indexSession, artifactId, "row"),
  );
  return artifact === null ? null : mentionedIndexArtifact(artifact);
}

/** An index row's artifact, as the @-menu lists it. */
function mentionedIndexArtifact(
  artifact: EpicIndexArtifact,
): MentionedArtifact {
  return {
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    status: indexArtifactStatus(artifact),
    updatedAt: artifact.updatedAt,
  };
}

/**
 * A chat of the task, as the @-menu of the target's box names it. `null`
 * where that menu does not offer it: the box's own chat.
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

type SidebarNodeDragData = Extract<
  EpicCanvasDragSourceData,
  { readonly kind: typeof SIDEBAR_NODE_DND_TYPE }
>;

/**
 * The open task while the chat a task panel row was dragged for is still the
 * one the task holds under its id: no known host or owner differs
 * (`sameChatIdentity`; a fork keeps its source's id). `null` when the task is
 * closed, the chat is gone, or another chat now holds its id.
 */
function draggedChatState(source: SidebarNodeDragData): OpenEpicState | null {
  const handle = getOpenEpicRegistry().peek(source.epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, source.nodeId)) return null;
  const live = taskChatIdentity(
    chats[source.nodeId],
    getEpicSessionHandleHostId(handle),
  );
  const dragged = {
    id: source.nodeId,
    hostId: source.hostId,
    userId: source.ownerUserId,
  };
  return sameChatIdentity(dragged, live) ? state : null;
}

/**
 * The one line a box shows while a dragged task panel row is over it that the
 * box's @-menu does not offer (`chatMentionableInBox`: the box's own chat),
 * naming the chat as that menu names it; `null` for every other
 * drop, and for a chat that is gone or no longer the one dragged.
 */
export function chatMentionRefusal(
  source: EpicCanvasDragSourceData,
  box: ComposerMentionDropBox,
): string | null {
  if (source.kind !== SIDEBAR_NODE_DND_TYPE || !source.chatRow) {
    return null;
  }
  const state = draggedChatState(source);
  if (state === null) return null;
  if (chatMentionableInBox(source.nodeId, box.chatId)) return null;
  const entry = taskChatMentionEntry({
    state,
    epicId: source.epicId,
    epicTitle: taskMentionTitleFromRawTitle(state.epic.title),
    chatId: source.nodeId,
    currentChatId: null,
  });
  return entry === null
    ? null
    : `Can't mention ${entry.label} in its own conversation`;
}

/**
 * A chat dragged from a task panel row: exactly what the box's @-menu
 * inserts for it, and nothing where that menu does not offer it or the chat
 * is no longer the one dragged. An artifact row: its artifact.
 */
function sidebarNodeMention(
  source: SidebarNodeDragData,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  if (source.chatRow) {
    if (draggedChatState(source) === null) return null;
    return chatMention(source.epicId, source.nodeId, target);
  }
  const handle = getOpenEpicRegistry().peek(source.epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  // An artifact row of a drag bound to the index lane: its bound row, as its
  // own tab draws it now.
  const dragged = readDraggedSidebarArtifact(source);
  if (dragged !== "projection") {
    if (dragged === null || !isEpicArtifactKind(dragged.kind)) return null;
    return mentionAttachmentFromSuggestion(
      currentEpicArtifactMentionEntry(
        mentionedIndexArtifact(dragged),
        source.epicId,
        state.epic.title,
      ),
    );
  }
  const record = epicTreeRecordForNodeId(state, source.nodeId, source.hostId);
  if (record === null || !isEpicArtifactKind(record.type)) return null;
  return artifactMention(source.epicId, {
    id: record.id,
    type: record.type,
    name: record.name,
  });
}

function pathMentionAttachment(args: {
  readonly pathKind: PathKind;
  readonly hostId: string;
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
    hostId: args.hostId,
    hostName: readHostNameSnapshot(args.hostId),
    label: args.label,
    description: fields.description,
  };
}

function workspaceFileMention(ref: WorkspaceFileRef): FileMentionAttachment {
  return pathMentionAttachment({
    pathKind: "file",
    hostId: ref.hostId,
    workspacePath: ref.workspacePath,
    relPath: ref.filePath,
    label: ref.name,
  });
}

function gitDiffMention(
  tile: GitDiffTileRef,
  targetHostId: string,
): MentionAttachment | null {
  if (tile.hostId !== targetHostId || tile.diff.kind !== "file") return null;
  return pathMentionAttachment({
    pathKind: "file",
    hostId: tile.hostId,
    workspacePath: tile.diff.runningDir,
    relPath: tile.diff.filePath,
    label: getBasename(tile.diff.filePath),
  });
}

/**
 * The file a chat changed, when it is in one of the box's folders; a relative
 * path, which an imported chat can hold, does not say which folder it is in.
 * Neither a diff of many files nor an artifact's diff (`snapshot-hash`) is one
 * file the @-menu offers.
 */
function snapshotDiffMention(
  tile: SnapshotDiffTileRef,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  if ((tile.chatHostId ?? tile.hostId) !== target.hostId) return null;
  if (
    tile.diff.kind !== "snapshot-segment" &&
    tile.diff.kind !== "snapshot-cumulative"
  ) {
    return null;
  }
  if (!isAbsolutePath(tile.diff.filePath)) return null;
  const file = workspaceFileRefFromLinkPath(
    target.hostId,
    target.mentionRoots,
    tile.diff.filePath,
  );
  return file === null ? null : workspaceFileMention(file);
}

/** The one file a diff is of; a diff of many files is no message context. */
function diffMention(
  tile: GitDiffTileRef | SnapshotDiffTileRef | PrDiffTileRef,
  target: ComposerMentionDropBox,
): MentionAttachment | null {
  if (isPrDiffTileRef(tile)) return null;
  return isGitDiffTileRef(tile)
    ? gitDiffMention(tile, target.hostId)
    : snapshotDiffMention(tile, target);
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
): MentionAttachment | null {
  if (!isEpicArtifactKind(source.artifact.type)) return null;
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
 * A tab of the canvas: the artifact it shows, or the chat or workspace file it
 * shows on the box's host. A tab of anything else (a terminal, a browser, a
 * diff, a pull request) is not message context.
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
      return workspaceFileMention(ref);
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
      return artifactMention(source.epicId, {
        id: ref.id,
        type: ref.type,
        name: ref.name,
      });
    default:
      return null;
  }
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
      return workspaceFileMention(source.ref);
    case WORKSPACE_FOLDER_DND_TYPE:
      if (source.hostId !== targetHostId) return null;
      return pathMentionAttachment({
        pathKind: "folder",
        hostId: source.hostId,
        workspacePath: source.workspacePath,
        relPath: source.folderPath,
        label: source.name,
      });
    case DIFF_TILE_DND_TYPE:
      return diffMention(source.tile, target);
    case CHAT_ARTIFACT_DND_TYPE:
      return chatArtifactMention(source);
    case ACTIVE_AGENT_DND_TYPE:
      return activeAgentMention(source, target);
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
