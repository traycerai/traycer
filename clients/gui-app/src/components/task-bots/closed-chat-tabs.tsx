import { useEffect, useEffectEvent } from "react";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useSnapshotLoading } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useEpicArchiveChat } from "@/hooks/epic/use-epic-chat-mutations";
import { readRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openAskedNewBot } from "@/lib/bots-in-tasks/start-thread";
import { readChatUse, whenChatUseKnown } from "@/lib/bots-in-tasks/unused-chat";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
} from "@/stores/epics/canvas/types";
import {
  forgetChatGreeting,
  pruneChatGreetings,
  readChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";

/** How long after each failed archive of a closed chat it is tried again. */
const ARCHIVE_RETRY_DELAYS_MS: ReadonlyArray<number> = [2_000, 10_000, 30_000];

/**
 * In a task's canvas: a new bot or a fresh thread of the person's whose last
 * tab closes while it is unused (`readChatUse`) is archived, so it leaves the
 * panel and the next "Add a bot" or thread plus makes a fresh one. A close
 * before the chat's record or conversation has arrived waits for them, until
 * the tab opens again, and a failed archive is tried again a few times. It
 * opens a new bot this tab asked for once its record arrives, and forgets the
 * greetings of chats the task no longer holds.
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

  /** Archives `chatId`, then `settled`; nothing when this window cannot ask its host to. */
  const archive = useEffectEvent(
    (
      chatId: string,
      tileHostId: string,
      settled: (archived: boolean) => void,
    ): void => {
      const handle = getOpenEpicRegistry().peek(epicId);
      if (handle === null) return;
      const chats = handle.store.getState().chats.byId;
      if (!Object.hasOwn(chats, chatId)) return;
      const ownerHostId = chats[chatId].hostId ?? tileHostId;
      const servingHostId = readRecordWriteServingHostId(
        ownerHostId,
        "epic.setChatArchived",
        handle.hostId,
      );
      if (
        servingHostId === null ||
        getNegotiatedHostMethods(servingHostId)?.has(
          SET_CHAT_ARCHIVED_METHOD,
        ) !== true
      ) {
        return;
      }
      // Each close awaits its own call: `mutate`'s callbacks answer only the
      // latest call, and two closed chats can be archiving at once.
      archiveChat
        .mutateAsync({ epicId, chatId, hostId: ownerHostId, archived: true })
        .then(
          () => {
            forgetChatGreeting(chatId);
            settled(true);
          },
          () => {
            settled(false);
          },
        );
    },
  );

  useEffect(() => {
    // Closed chats waiting for their use to arrive or for an archive retry,
    // by chat id, each with the cancel of its wait.
    const waiting = new Map<string, () => void>();
    let watching = true;
    const stopWaiting = (chatId: string): void => {
      waiting.get(chatId)?.();
      waiting.delete(chatId);
    };
    const archiveUnused = (
      chatId: string,
      tileHostId: string,
      failures: number,
    ): void => {
      archive(chatId, tileHostId, (archived) => {
        if (!watching || archived) return;
        if (failures >= ARCHIVE_RETRY_DELAYS_MS.length) return;
        const timer = window.setTimeout(() => {
          waiting.delete(chatId);
          closed(chatId, tileHostId, failures + 1);
        }, ARCHIVE_RETRY_DELAYS_MS[failures]);
        waiting.set(chatId, () => {
          window.clearTimeout(timer);
        });
      });
    };
    const closed = (
      chatId: string,
      tileHostId: string,
      failures: number,
    ): void => {
      stopWaiting(chatId);
      const use = readChatUse(epicId, chatId, tileHostId);
      if (use === "unused") archiveUnused(chatId, tileHostId, failures);
      if (use !== "unknown") return;
      waiting.set(
        chatId,
        whenChatUseKnown({
          taskId: epicId,
          chatId,
          sessionHostId: tileHostId,
          timeoutMs: null,
          answered: (known) => {
            waiting.delete(chatId);
            if (known === "unused") archiveUnused(chatId, tileHostId, failures);
          },
        }),
      );
    };

    let tiles =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId;
    let open = openChats(useEpicCanvasStore.getState().canvasByTabId[tabId]);
    const unsubscribe = useEpicCanvasStore.subscribe((state) => {
      const canvas = state.canvasByTabId[tabId];
      if (canvas?.tilesByInstanceId === tiles) return;
      tiles = canvas?.tilesByInstanceId;
      const next = openChats(canvas);
      // A canvas that is gone closed the task, not its tabs.
      if (open !== null && next !== null) {
        for (const [chatId, hostId] of open) {
          if (!next.has(chatId)) closed(chatId, hostId, 0);
        }
        for (const chatId of next.keys()) stopWaiting(chatId);
      }
      open = next;
    });
    return () => {
      watching = false;
      unsubscribe();
      for (const cancel of waiting.values()) cancel();
      waiting.clear();
    };
  }, [epicId, tabId]);

  // A bot this tab asked for whose create's answer a reload lost opens here
  // once its record arrives.
  useEffect(() => {
    for (const chatId of chatIds) {
      if (readChatGreeting(chatId)?.opensInTabId === tabId) {
        openAskedNewBot(epicId, chatId);
      }
    }
  }, [chatIds, epicId, tabId]);

  // A chat missing from the rows is gone only once the chat list has
  // answered: until then a reload's rows can lag its snapshot.
  useEffect(() => {
    if (!snapshotLoaded || !chatListAuthoritative) return;
    pruneChatGreetings(epicId, new Set(chatIds), Date.now());
  }, [chatIds, chatListAuthoritative, epicId, snapshotLoaded]);

  return null;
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
