import { useEffect, useEffectEvent } from "react";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useSnapshotLoading } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useEpicArchiveChat } from "@/hooks/epic/use-epic-chat-mutations";
import { readRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { isUnwritten } from "@/lib/bots-in-tasks/start-thread";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
} from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  forgetChatGreeting,
  pruneChatGreetings,
  readChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";

/**
 * In a task's canvas: a new bot or a fresh thread of the person's whose last
 * tab closes with nothing sent and nothing typed is archived, so it leaves the
 * panel and the next "Add a bot" or thread plus makes a fresh one. It also
 * forgets the greetings of chats the task no longer holds.
 */
export function ClosedChatTabsWatcher(props: {
  readonly epicId: string;
  readonly tabId: string;
}): null {
  const { epicId, tabId } = props;
  const archiveChat = useEpicArchiveChat();
  const { snapshotLoaded } = useSnapshotLoading();
  const chatListAuthoritative = useEpicChatRecordListAuthoritative();
  const chatIds = useEpicStore((state) => state.chats.allIds);

  const closed = useEffectEvent((chatId: string, tileHostId: string): void => {
    const handle = getOpenEpicRegistry().peek(epicId);
    if (handle === null) return;
    const chats = handle.store.getState().chats.byId;
    if (!Object.hasOwn(chats, chatId)) return;
    const chat = chats[chatId];
    if (!chat.ownedByViewer || chat.archivedAt !== null) return;
    if (!archivedWhenClosedUntouched(chat)) return;
    // Read before the tab's own teardown releases the session.
    const session = getChatSessionRegistry().peek(epicId, chatId, tileHostId);
    if (session === null || !isUnwritten(session.store.getState())) return;
    if (!isEmptyLandingDraftContent(readComposerDraftSnapshot(chatId).content))
      return;
    const ownerHostId = chat.hostId ?? tileHostId;
    const servingHostId = readRecordWriteServingHostId(
      ownerHostId,
      "epic.setChatArchived",
      handle.hostId,
    );
    if (
      servingHostId === null ||
      getNegotiatedHostMethods(servingHostId)?.has(SET_CHAT_ARCHIVED_METHOD) !==
        true
    ) {
      return;
    }
    archiveChat.mutate(
      { epicId, chatId, hostId: ownerHostId, archived: true },
      {
        onSuccess: () => {
          forgetChatGreeting(chatId);
        },
      },
    );
  });

  useEffect(() => {
    let tiles =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId;
    let open = openChats(useEpicCanvasStore.getState().canvasByTabId[tabId]);
    return useEpicCanvasStore.subscribe((state) => {
      const canvas = state.canvasByTabId[tabId];
      if (canvas?.tilesByInstanceId === tiles) return;
      tiles = canvas?.tilesByInstanceId;
      const next = openChats(canvas);
      // A canvas that is gone closed the task, not its tabs.
      if (open !== null && next !== null) {
        for (const [chatId, hostId] of open) {
          if (!next.has(chatId)) closed(chatId, hostId);
        }
      }
      open = next;
    });
  }, [tabId]);

  // A chat missing from the rows is gone only once the chat list has
  // answered: until then a reload's rows can lag its snapshot.
  useEffect(() => {
    if (!snapshotLoaded || !chatListAuthoritative) return;
    pruneChatGreetings(epicId, new Set(chatIds), Date.now());
  }, [chatIds, chatListAuthoritative, epicId, snapshotLoaded]);

  return null;
}

/** A bot this device added, or a thread started fresh rather than from a message. */
function archivedWhenClosedUntouched(chat: ChatProjection): boolean {
  const freshThread =
    chat.threadOf !== undefined &&
    chat.threadOf.length > 0 &&
    (chat.anchorMessageId ?? null) === null;
  return freshThread || readChatGreeting(chat.id)?.script === "bot";
}

/** The chats with a tab open in `canvas`, live or published, by chat id with that tab's host. */
function openChats(
  canvas: EpicCanvasState | undefined,
): ReadonlyMap<string, string> | null {
  if (canvas === undefined) return null;
  const open = new Map<string, string>();
  for (const ref of Object.values(canvas.tilesByInstanceId)) {
    if (ref === undefined) continue;
    if (ref.type === "chat") open.set(ref.id, ref.hostId);
    else if (isPublishedChatTileRef(ref)) open.set(ref.chatId, ref.ownerHostId);
  }
  return open;
}
