import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useShallow } from "zustand/react/shallow";
import type { ThreadStart } from "@traycer/protocol/host/epic/thread-starts";
import { useThreadAnchorSeen } from "@/components/courier/use-thread-anchor-text";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  holdThreadStartReader,
  liveThreadStartSource,
  peekThreadStartReader,
  subscribeHeldThreadStartReaders,
  type ThreadStartReader,
  type ThreadStartSource,
} from "@/lib/bots-in-tasks/thread-start-reader";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";

/**
 * How often a thread whose bot this window holds no record of is asked again
 * while it is on screen: with no record, no change of the bot's chat is ever
 * seen here.
 */
const HIDDEN_BOT_REFRESH_MS = 30_000;

/**
 * Whether the message a thread started from is still in its bot's chat:
 * `present`, `removed`, or `unknown` while nothing can say (a fresh thread,
 * the owning computer offline, older or unreachable, the answer still
 * loading). The bot's chat open in this window holding that message is
 * `present`, whatever was read.
 *
 * Read from the computer that holds the thread (its bot's), one request at a
 * time, shared with every other view of the same thread here, and asked again
 * when the thread is opened, on focus, when that computer is reachable again,
 * and when the bot's chat is seen to change, which also withdraws a
 * `removed`.
 */
export function useThreadStart(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly botChatId: string;
  readonly botHostId: string | null;
  readonly anchorMessageId: string | null;
}): ThreadStart {
  const { taskId, chatId, botChatId, anchorMessageId } = input;
  const record = useEpicStore(
    useShallow((s) => {
      const thread = Object.hasOwn(s.chats.byId, chatId)
        ? s.chats.byId[chatId]
        : null;
      const bot = Object.hasOwn(s.chats.byId, botChatId)
        ? s.chats.byId[botChatId]
        : null;
      return {
        hostId: thread?.hostId ?? null,
        ownerUserId: thread?.userId ?? null,
        botUpdatedAt: bot?.updatedAt ?? null,
      };
    }),
  );
  const binding = useHostBinding();
  const client = useMemo(
    () =>
      record.hostId === null
        ? null
        : resolveNamedHostClient(binding, record.hostId),
    [binding, record.hostId],
  );
  const viewerUserId = useReactiveHostReadiness(client).requestContextUserId;
  const source = useMemo(
    () =>
      anchorMessageId === null ||
      client === null ||
      viewerUserId === null ||
      record.hostId === null ||
      record.ownerUserId === null
        ? null
        : liveThreadStartSource({
            client,
            viewerUserId,
            hostId: record.hostId,
            taskId,
            chatId,
            ownerUserId: record.ownerUserId,
          }),
    [
      anchorMessageId,
      chatId,
      client,
      record.hostId,
      record.ownerUserId,
      taskId,
      viewerUserId,
    ],
  );
  const reader = useHeldReader(source);
  const refresh = useCallback(async () => {
    reader?.refresh();
  }, [reader]);
  useRefetchOnWindowFocus(refresh);
  useRefreshWhenReachable(record.hostId, reader);
  useChangedWhenBotChanges(record.botUpdatedAt, reader);
  useEffect(() => {
    if (reader === null || record.botUpdatedAt !== null) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") reader.refresh();
    }, HIDDEN_BOT_REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [reader, record.botUpdatedAt]);
  const read = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        reader === null ? () => undefined : reader.subscribe(listener),
      [reader],
    ),
    () => reader?.current ?? "unknown",
    () => "unknown",
  );
  const seen = useThreadAnchorSeen({
    taskId,
    botChatId,
    botHostId: input.botHostId,
    anchorMessageId,
  });
  return seen ? "present" : read;
}

/**
 * The shared reader for `source`: held by an effect, whose cleanup is the one
 * that pairs with the committed hold, and asked once when held; read back
 * from the held readers, so no state is set from the effect.
 */
function useHeldReader(
  source: ThreadStartSource | null,
): ThreadStartReader | null {
  useEffect(() => {
    if (source === null) return undefined;
    const held = holdThreadStartReader(source);
    held.reader.refresh();
    return () => {
      held.release();
    };
  }, [source]);
  return useSyncExternalStore(
    subscribeHeldThreadStartReaders,
    () => (source === null ? null : peekThreadStartReader(source.key)),
    () => null,
  );
}

/** Asks again when the thread's computer turns reachable after it was not. */
function useRefreshWhenReachable(
  hostId: string | null,
  reader: ThreadStartReader | null,
): void {
  const reachable = useHostReachability(hostId ?? "").status === "reachable";
  const wasReachable = useRef(reachable);
  useEffect(() => {
    if (reachable && !wasReachable.current && hostId !== null) {
      reader?.refresh();
    }
    wasReachable.current = reachable;
  }, [hostId, reachable, reader]);
}

/** Tells the reader when the bot's record shows its chat changed. */
function useChangedWhenBotChanges(
  botUpdatedAt: number | null,
  reader: ThreadStartReader | null,
): void {
  const seenAt = useRef(botUpdatedAt);
  useEffect(() => {
    if (seenAt.current === botUpdatedAt) return;
    seenAt.current = botUpdatedAt;
    reader?.changed();
  }, [botUpdatedAt, reader]);
}
