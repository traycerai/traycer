import { useEffect, useMemo, useRef } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  useChatLookupSender,
  useHoldChats,
} from "@/hooks/chats/use-chat-lookups";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useTabChatIds } from "@/hooks/chats/use-tab-chat-ids";
import {
  useTaskChatNotices,
  useTaskFeedChatIds,
} from "@/hooks/chats/use-task-feed-chat-ids";
import { classifiableChat } from "@/lib/bots-in-tasks/classify-task-chat";
import {
  ensureChatsHeld,
  readAbsentChatNamedByNotice,
} from "@/lib/chats/ensure-chats-held";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { changedRows } from "@/stores/epics/open-epic/runtime/changed-rows";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";

/**
 * Holds the chats the open task has a use for while this is mounted: those its
 * feeds and its tabs name, and the chats above each, up to the bot or thread it
 * works for. One the task's list leaves out is read by id, through the client
 * of the session around this, and stays while something names it.
 */
export function useHoldTaskChats(handle: OpenEpicStoreHandle): void {
  useChatLookupSender();
  const { epicId, hostId, store } = handle;
  const inFeeds = useTaskFeedChatIds(epicId);
  const inTabs = useTabChatIds(epicId);
  const pendingCreates = useEpicCanvasStore(
    (state) => state.pendingCreateArtifactIds,
  );
  const named = useMemo(
    () => [...inFeeds, ...inTabs].filter((id) => !pendingCreates.has(id)),
    [inFeeds, inTabs, pendingCreates],
  );
  const selectAncestors = useMemo(() => ancestorReader(named), [named]);
  const above = useStore(store, useShallow(selectAncestors));
  useEffect(
    () => ensureChatsHeld(handle, [...named, ...above], hostId),
    [handle, hostId, named, above],
  );
  const notices = useTaskChatNotices(epicId);
  const seen = useRef<{
    handle: OpenEpicStoreHandle;
    keys: ReadonlySet<string>;
  } | null>(null);
  useEffect(() => {
    const earlier = seen.current?.handle === handle ? seen.current.keys : null;
    for (const notice of notices) {
      if (!earlier?.has(notice.occurrence))
        readAbsentChatNamedByNotice(handle, notice.chatId);
    }
    seen.current = {
      handle,
      keys: new Set(notices.map((notice) => notice.occurrence)),
    };
  }, [handle, notices]);
}

const NO_CHAT_ANCESTORS: readonly string[] = [];

/** Holds endpoints of a loaded surface and each worker's known ancestry. */
export function useHoldChatsWithAncestors(
  ids: ReadonlySet<string>,
  includeAncestors: boolean,
): void {
  const named = useMemo(() => [...ids], [ids]);
  const selectAncestors = useMemo(
    () => ancestorReader(includeAncestors ? named : NO_CHAT_ANCESTORS),
    [includeAncestors, named],
  );
  const above = useMaybeEpicStore(
    useShallow(selectAncestors),
    NO_CHAT_ANCESTORS,
  );
  const wanted = useMemo(() => new Set([...named, ...above]), [named, above]);
  useHoldChats(wanted);
}

/** An unrelated chat's writes do not revisit the names a surface already holds. */
function ancestorReader(named: readonly string[]) {
  const roots = new Set(named);
  let previous: ChatsSlice["byId"] | null = null;
  let ancestors = NO_CHAT_ANCESTORS;
  let above = new Set<string>();
  return ({ chats }: { readonly chats: ChatsSlice }): readonly string[] => {
    const changed =
      previous === null ? null : changedRows(previous, chats.byId);
    previous = chats.byId;
    if (roots.size === 0) return NO_CHAT_ANCESTORS;
    if (
      changed !== null &&
      !changed.some((id) => roots.has(id) || above.has(id))
    )
      return ancestors;
    ancestors = chatIdsAbove(named, chats.byId);
    above = new Set(ancestors);
    return ancestors;
  };
}

/** Reads a chat named by a surface, retaining it for the surface's lifetime. */
export function useNamedChat(
  chatId: string | null,
  includeAncestors: boolean,
): ChatProjection | null {
  const ids = useMemo(() => new Set(chatId === null ? [] : [chatId]), [chatId]);
  useHoldChatsWithAncestors(ids, includeAncestors);
  return useMaybeEpicStore(
    (state) => (chatId === null ? null : chatRow(state.chats.byId, chatId)),
    null,
  );
}

/**
 * The chats above each of `ids`, as far as the held rows tell: the last of a
 * chain may be one the task does not hold yet, whose row tells the next.
 */
function chatIdsAbove(
  ids: readonly string[],
  byId: ChatsSlice["byId"],
): readonly string[] {
  const above = new Set<string>();
  for (const named of ids) {
    let id = chatIdAbove(named, byId);
    while (id !== null && !above.has(id)) {
      above.add(id);
      id = chatIdAbove(id, byId);
    }
  }
  return [...above];
}

/**
 * The chat above `chatId`, or `null` for a bot, a thread or an artifact's
 * chat, and for one not held.
 */
function chatIdAbove(chatId: string, byId: ChatsSlice["byId"]): string | null {
  if (!Object.hasOwn(byId, chatId)) return null;
  const { chatKind, threadOf, parentId, parentKind } = classifiableChat(
    byId[chatId],
  );
  const isAgent = chatKind === null ? threadOf === null : chatKind === "agent";
  const ofArtifact =
    parentKind === "artifact" || parentKind === "deleted-artifact";
  return isAgent && !ofArtifact ? parentId : null;
}
