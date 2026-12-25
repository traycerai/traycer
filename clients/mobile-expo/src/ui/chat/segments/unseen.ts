import { useEffect, useMemo, useRef, useState } from "react";
import {
  courierItemTime,
  courierRowTime,
} from "@/components/courier/courier-transcript-projection";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useScreenActive } from "../../shell/stack";

/** Replies sent after `after` and by `upTo` are new to the reader. */
export interface Unseen {
  readonly after: number;
  readonly upTo: number;
}

/** How long after the chat is on screen what it still catches up on is new. */
const SETTLE_MS = 1500;

interface Showing {
  readonly shown: boolean;
  readonly unseen: Unseen | null;
  /** When the reader last saw the chat, until this showing has settled. */
  readonly since: number | null;
}

/**
 * What was new in a chat when it last came on screen, and the note that it has
 * been seen. A phone reads what it missed only after it is back, so a showing
 * takes what arrives in its first moments as new and nothing after them.
 */
export function useUnseen({
  chatId,
  updatedAt,
  messages,
  current,
}: {
  chatId: string;
  /** When the chat last changed, `null` where reading it is not noted. */
  updatedAt: number | null;
  messages: ReadonlyArray<ChatMessage>;
  /** The newest messages are loaded and the chat is live. */
  current: boolean;
}): Unseen | null {
  const shown = useScreenActive();
  const lastSeenAt = useThreadReadStore((state) =>
    Object.hasOwn(state.byChatId, chatId)
      ? state.byChatId[chatId].lastSeenAt
      : 0,
  );
  const since = shown && lastSeenAt > 0 ? lastSeenAt : null;
  const [showing, setShowing] = useState<Showing>({
    shown,
    unseen: null,
    since,
  });
  if (showing.shown !== shown) setShowing({ ...showing, shown, since });

  const newest = newestAt(messages);
  const latest = useRef(newest);
  useEffect(() => {
    latest.current = newest;
  });
  const settling = current && showing.since !== null;
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(
      () => setShowing((now) => settled(now, latest.current)),
      SETTLE_MS,
    );
    return () => clearTimeout(timer);
  }, [settling]);

  const markThreadSeen = useThreadReadStore((state) => state.markThreadSeen);
  useEffect(() => {
    if (shown && current && updatedAt !== null)
      markThreadSeen(chatId, updatedAt);
  }, [chatId, current, markThreadSeen, shown, updatedAt]);

  const from = showing.since;
  const caught = from !== null && newest > from;
  return useMemo(
    () => (caught ? { after: from, upTo: Infinity } : showing.unseen),
    [caught, from, showing.unseen],
  );
}

function settled(now: Showing, newest: number): Showing {
  if (now.since === null) return now;
  // An earlier message can have ended after the last one.
  const upTo = Math.max(newest, Date.now());
  return {
    ...now,
    since: null,
    unseen: newest > now.since ? { after: now.since, upTo } : now.unseen,
  };
}

/** When the last thing in the chat was sent. */
function newestAt(messages: ReadonlyArray<ChatMessage>): number {
  const last = messages.at(-1);
  return last === undefined
    ? 0
    : last.segments.reduce(
        (at, segment) => courierItemTime(segment, at),
        courierRowTime(last),
      );
}
