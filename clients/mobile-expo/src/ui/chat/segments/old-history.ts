import { useMemo } from "react";
import { oldHistoryCut, type OldHistoryCut } from "@/lib/chat/old-history-cut";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useCourierViewChoice } from "@/stores/courier/courier-detailed-view-store";
import type { ChatHistoryFact } from "@traycer/protocol/host/epic/chat-records";
import type { TaskPeople } from "../task-people";
import { useSession } from "./work/session";

const PENDING: ChatHistoryFact = { version: 1, state: "pending" };
const WHOLE: OldHistoryCut = { kind: "whole" };

/**
 * What is known about the chat's messages from before bots in tasks: from its
 * computer, else from the task's record of it. Null until the chat is loaded,
 * and for a chat that predates bots itself.
 */
export function useHistoryFact({
  oldHistory,
  labelled,
}: Pick<TaskPeople, "oldHistory" | "labelled">): ChatHistoryFact | null {
  const live = useSession((state) => state.history?.value ?? null);
  const loaded = useSession((state) => state.snapshotLoaded) ?? false;
  return live ?? oldHistory ?? (loaded && labelled ? PENDING : null);
}

/**
 * Which rows Focused draws as Detailed does: those from before bots in tasks,
 * whose agent wrote prose and sent nothing. All of them, too, while the host
 * cannot say which those are. Null for a chat that has none. The same object
 * until the answer changes.
 */
export function useOldHistoryCut({
  chatId,
  fact,
  messages,
  window,
}: {
  chatId: string;
  fact: ChatHistoryFact | null;
  messages: ReadonlyArray<ChatMessage>;
  window: TranscriptWindow | null;
}): OldHistoryCut | null {
  const chosen = useCourierViewChoice(chatId) !== null;
  const cut = useMemo(() => {
    if (fact === null) return null;
    if (fact.state === "pending") return chosen ? null : WHOLE;
    if (fact.state === "unavailable") return WHOLE;
    return oldHistoryCut({ oldHistory: fact, messages, window });
  }, [chosen, fact, messages, window]);
  const kind = cut?.kind ?? null;
  const before = cut?.kind === "fold" ? cut.before : null;
  return useMemo(() => {
    if (kind === "whole") return WHOLE;
    return before === null ? null : { kind: "fold", before };
  }, [before, kind]);
}
