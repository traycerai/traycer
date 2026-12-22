import { toast } from "sonner";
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
import type { TaskChatRow } from "./task-bots-model";

type ThreadSource = Pick<
  EpicCanvasSidebarNodeDragData,
  "hostId" | "ownerUserId" | "nodeId"
>;

function eligible(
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
    !row.pendingMove &&
    row.archivedAt === null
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
): boolean {
  if (target.chatKind === "bot") return true;
  if (target.chatKind !== "thread" || !target.threadOf) return false;
  const bot = eligible(state, drag, target.threadOf);
  if (bot?.chatKind !== "bot") return false;
  const seen = new Set([drag.nodeId]);
  let row = target;
  while (!seen.has(row.id)) {
    seen.add(row.id);
    if (!row.originThreadId) return true;
    const parent = eligible(state, drag, row.originThreadId);
    if (parent?.chatKind !== "thread" || parent.threadOf !== target.threadOf)
      return false;
    row = parent;
  }
  return false;
}

export function threadDestination(
  state: OpenEpicState,
  source: ThreadSource,
  id: string,
) {
  const chat = eligible(state, source, source.nodeId);
  const target = eligible(state, source, id);
  if (
    chat?.chatKind !== "thread" ||
    !target ||
    id === (chat.originThreadId ?? chat.threadOf) ||
    !validParent(state, source, target)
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
  readonly isSetAside: (chat: TaskChatRow) => boolean;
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
      eligible(state, source, source.nodeId)?.chatKind === "thread"
    );
  }
  function placement(source: EpicCanvasDragSourceData, key: string) {
    const row = input.rows.get(key);
    if (!handle || !row || input.isSetAside(row) || !accepts(source))
      return null;
    const state = handle.store.getState();
    const target = threadDestination(state, source, row.id);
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
      mutation.mutate(request, {
        onSuccess: (result) => {
          if (!result.updated) toast.error("Couldn't move thread.");
        },
      });
    },
  };
}
