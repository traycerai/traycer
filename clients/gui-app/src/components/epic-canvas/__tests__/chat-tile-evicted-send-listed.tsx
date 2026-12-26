import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  ChatRecordSummaryV17,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import { useChatById } from "@/lib/epic-selectors";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

/** The chat in its host's list, which says whether the host dropped its records. */
export function ListedChat(props: {
  readonly children: ReactNode;
  readonly chatId: string;
  readonly evicted: boolean;
  readonly record: ChatRecordSummaryV17 | CompatibleChatRecordSummary;
}): ReactNode {
  const handle = useOpenEpicHandle();
  // The harness's own list names the chat too. It answers first, so that this
  // row is the one the task keeps.
  const harnessAnswered = useSyncExternalStore(
    handle.store.subscribe,
    () => handle.store.getState().chatRecordListAuthoritative,
  );
  const row = useChatById(props.chatId);
  const evicted = useSyncExternalStore(handle.store.subscribe, () =>
    handle.store.getState().evictedChatIds.has(props.chatId),
  );
  const listed =
    harnessAnswered &&
    row?.userId === props.record.ownerUserId &&
    evicted === props.evicted;
  // Once listed, the tile stays mounted and a case may change what the list
  // says of the chat.
  const [shown, setShown] = useState(false);
  if (listed && !shown) setShown(true);
  useLayoutEffect(() => {
    if (!harnessAnswered || listed || shown) return;
    const store = handle.store.getState();
    store.applyChatRecords([{ ownerEpoch: 0, ...props.record }], null);
    store.applyChatRecordEvictions([
      { chatId: props.chatId, evicted: props.evicted },
    ]);
  }, [harnessAnswered, listed, shown, handle, props]);
  return shown ? props.children : null;
}
