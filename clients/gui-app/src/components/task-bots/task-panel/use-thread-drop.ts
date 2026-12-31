import {
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useThreadPlacement } from "@/hooks/epic/use-epic-chat-mutations";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { isEditableRole } from "@/lib/epic-permissions";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { PanelChatIdentity } from "./use-panel-set-aside";
import type { TaskChatRow } from "./task-bots-model";

type ThreadSource = Pick<
  EpicCanvasSidebarNodeDragData,
  "hostId" | "ownerUserId" | "nodeId"
>;

function localRow(
  state: OpenEpicState,
  drag: ThreadSource,
  id: string,
): ChatProjection | null {
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, id) || isProvisionalRecordRow(state, id))
    return null;
  const row = chats[id];
  return row.ownedByViewer &&
    row.hostId === drag.hostId &&
    row.userId === drag.ownerUserId &&
    !row.external &&
    !row.pendingMove
    ? row
    : null;
}

// Follow the actual origin links, including ancestors hidden by a filter or
// flattened by the depth limit. Walking the target path avoids scanning the task
// for descendants on every pointer move.
function validParent(
  state: OpenEpicState,
  drag: ThreadSource,
  target: ChatProjection,
  isSetAside: (chat: PanelChatIdentity) => boolean,
): boolean {
  if (target.chatKind === "bot") return true;
  if (target.chatKind !== "thread" || !target.threadOf) return false;
  const bot = localRow(state, drag, target.threadOf);
  if (bot?.chatKind !== "bot" || bot.archivedAt !== null || isSetAside(bot))
    return false;
  const seen = new Set([drag.nodeId]);
  let row = target;
  while (!seen.has(row.id)) {
    seen.add(row.id);
    if (!row.originThreadId) return true;
    const parent = localRow(state, drag, row.originThreadId);
    if (parent?.chatKind !== "thread" || parent.threadOf !== target.threadOf)
      return false;
    row = parent;
  }
  return false;
}

function threadDestination(
  state: OpenEpicState,
  source: ThreadSource,
  id: string,
  isSetAside: (chat: PanelChatIdentity) => boolean,
) {
  const chat = localRow(state, source, source.nodeId);
  const target = localRow(state, source, id);
  if (
    chat?.chatKind !== "thread" ||
    !target ||
    (target.chatKind === "bot" ? target.id : target.threadOf) !==
      chat.threadOf ||
    isSetAside(target) ||
    target.archivedAt !== null ||
    id === (chat.originThreadId ?? chat.threadOf) ||
    !validParent(state, source, target, isSetAside)
  )
    return null;
  return target;
}

export interface ThreadDrop {
  readonly pending: boolean;
  accepts(source: EpicCanvasDragSourceData): boolean;
  canDrop(source: EpicCanvasDragSourceData, key: string): boolean;
  move(source: EpicCanvasDragSourceData, key: string): void;
}

export function useThreadDrop(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly rows: ReadonlyMap<string, TaskChatRow>;
  readonly isSetAside: (chat: PanelChatIdentity) => boolean;
}): ThreadDrop {
  const handle = useMaybeOpenEpicHandle();
  const mutation = useThreadPlacement();
  function accepts(
    source: EpicCanvasDragSourceData,
  ): source is EpicCanvasSidebarNodeDragData {
    if (
      source.kind !== SIDEBAR_NODE_DND_TYPE ||
      source.rowKind !== "thread" ||
      !source.chatRow ||
      source.mentionOnly ||
      source.epicId !== input.epicId ||
      source.viewTabId !== input.tabId ||
      mutation.isPending ||
      !handle
    )
      return false;
    const state = handle.store.getState();
    const version = readHostMethodSchemaVersion(
      source.hostId,
      "epic.reparentChat",
    );
    return (
      version?.major === 1 &&
      version.minor >= 1 &&
      state.connectionStatus !== "closed" &&
      isEditableRole(state.permissionRole ?? state.confirmedPermissionRole) &&
      localRow(state, source, source.nodeId)?.chatKind === "thread"
    );
  }
  function placement(source: EpicCanvasDragSourceData, key: string) {
    const row = input.rows.get(key);
    if (!handle || !row || !accepts(source)) return null;
    const state = handle.store.getState();
    const target = threadDestination(state, source, row.id, input.isSetAside);
    if (!target || row.hostId !== target.hostId || row.userId !== target.userId)
      return null;
    return {
      hostId: source.hostId,
      epicId: source.epicId,
      chatId: source.nodeId,
      newParentId: row.id,
      threadAction: "move" as const,
    };
  }
  return {
    pending: mutation.isPending,
    accepts,
    canDrop: (source, key) => placement(source, key) !== null,
    move(source: EpicCanvasDragSourceData, key: string) {
      const request = placement(source, key);
      if (!request) return;
      mutation.mutate(request);
    },
  };
}
