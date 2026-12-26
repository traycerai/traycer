import { useId, useLayoutEffect, useMemo } from "react";
import type { ChatUnreadRepliesResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  chatQueryFence,
  useChatLocateRowAnswer,
  useChatTranscriptRequester,
} from "@/hooks/chats/use-chat-locate-row";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { skeletonOrdinalByRowId } from "@/stores/chats/transcript-window";
import type { CourierUnseen } from "./use-courier-chat";

import type { UnreadResult, UnreadSource } from "./unread-reply";

interface LookupProps {
  readonly source: UnreadSource;
  readonly showing: CourierUnseen;
  readonly report: (answer: UnreadResult) => void;
}

// A sibling of the transcript. Neither opening nor switching views waits for
// the read, and a hidden tab has no subscriber to receive a late answer.
export function ChatUnreadLookup({ source, showing, report }: LookupProps) {
  const client = useChatTranscriptRequester(source);
  const supported = useHostSupportsMethod(
    client?.getActiveHostId() ?? null,
    "chat.unreadReplies",
  );
  const fence = chatQueryFence(source.poolStream);
  const opening = useId();
  const enabled = supported && fence.open;
  const query = useHostQuery<HostRpcRegistry, "chat.unreadReplies">({
    client,
    method: "chat.unreadReplies",
    params: { epicId: source.epicId, chatId: source.chatId, ...showing },
    cacheKeyIdentity: [opening, source.epoch, source.stream, ...fence.identity],
    ...fence.dispatchGuard,
    options: { enabled, staleTime: Infinity, gcTime: 0, retry: false },
  });
  const reply = enabled ? query.data : undefined;
  const ordinal = useFirstReplyOrdinal(source, reply);
  const answer = useMemo<UnreadResult>(() => {
    if (!enabled) return null;
    if (query.isPending || ordinal === "pending") return "pending";
    if (!reply || reply.count === null) return "unknown";
    return { ...reply, count: reply.count, ordinal };
  }, [enabled, query.isPending, ordinal, reply]);
  useLayoutEffect(() => {
    report(answer);
    return () => report(null);
  }, [answer, report]);
  return null;
}

function useFirstReplyOrdinal(
  source: UnreadSource,
  reply: ChatUnreadRepliesResponse | undefined,
) {
  const rowId = reply?.firstRowId ?? null;
  const blockId = reply?.firstBlockId ?? null;
  const known =
    rowId === null
      ? undefined
      : skeletonOrdinalByRowId(source.skeleton).get(rowId);
  // Only a hole in the streamed skeleton needs a coordinate. The block
  // locator disambiguates two replies in the same turn.
  const location = useChatLocateRowAnswer({
    ...source,
    target:
      blockId !== null && known === undefined
        ? { kind: "block", blockId }
        : null,
  });
  // A press between the two answers must still reach the host's target.
  if (blockId !== null && known === undefined && location.status === "waiting")
    return "pending" as const;
  return (
    known ??
    (location.status === "found" &&
    (location.row === null || location.row.rowId === rowId)
      ? location.ordinal
      : null)
  );
}
