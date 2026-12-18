import { useState, type ReactNode } from "react";
import type {
  ChatRecordSummaryV17,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

export function ListedEvicted(props: {
  readonly children: ReactNode;
  readonly chatId: string;
  readonly record: ChatRecordSummaryV17 | CompatibleChatRecordSummary;
}): ReactNode {
  const handle = useOpenEpicHandle();
  const [listed] = useState(() => {
    const store = handle.store.getState();
    store.applyChatRecords([{ ownerEpoch: 0, ...props.record }], null);
    store.applyChatRecordEvictions([{ chatId: props.chatId, evicted: true }]);
    return true;
  });
  return listed ? props.children : null;
}
