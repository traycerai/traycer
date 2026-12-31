import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { isNextRow } from "@/stores/chats/background-event-fold";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type {
  ChatMessage as ChatMessageModel,
  TraycerNotice,
} from "@/stores/composer/chat-store";

/**
 * A message Traycer sent the agent about its work (another agent stopped,
 * failed or never replied, a call was held). A person's answer to a request
 * has the same sender and is drawn as that person's message, so it is none.
 */
function isTraycerNoticeRow(row: ChatMessageModel): boolean {
  return (
    row.role === "user" &&
    row.agentSenderInfo?.agentId === TRAYCER_SYSTEM_SENDER_AGENT_ID &&
    requestIdOfAnswerMessage(row.id) === null
  );
}

export function traycerNoticeOf(row: ChatMessageModel): TraycerNotice {
  return {
    id: row.id,
    text: row.content,
    sentAt: row.sentAt ?? row.createdAt,
  };
}

/**
 * Notices with nothing between them become one row: the NEWEST keeps its place
 * and carries them all (`traycerNotices`), so the chat's last row is always
 * drawn, and the older rows leave the list as `foldBackgroundEventRows` has its
 * rows leave. A run's row, and the agent's row right above it, also stand close
 * to what follows (`closeToNext`): a notice is part of the agent's work, not a
 * message in the conversation.
 *
 * Returns `rows` itself when it holds no notice.
 */
export function foldTraycerNoticeRows(
  rows: ReadonlyArray<ChatMessageModel>,
  window: TranscriptWindow | null,
): ReadonlyArray<ChatMessageModel> {
  if (!rows.some(isTraycerNoticeRow)) return rows;
  const drawn: ChatMessageModel[] = [];
  let run: ReadonlyArray<TraycerNotice> = [];
  let previous: ChatMessageModel | null = null;
  for (const row of rows) {
    const follows = previous !== null && isNextRow(previous, row, window);
    const above = drawn.at(-1);
    previous = row;
    const isNotice = isTraycerNoticeRow(row);
    // The gap over a message somebody wrote, or over rows not loaded, stays a
    // conversation's gap.
    if (
      above !== undefined &&
      run.length > 0 &&
      !(follows && (isNotice || row.role === "assistant"))
    ) {
      drawn[drawn.length - 1] = { ...above, closeToNext: false };
    }
    if (!isNotice) {
      run = [];
      drawn.push(row);
      continue;
    }
    if (follows && run.length > 0) {
      drawn.pop();
    } else {
      run = [];
      if (above !== undefined && follows && above.role === "assistant") {
        drawn[drawn.length - 1] = { ...above, closeToNext: true };
      }
    }
    run = [...run, traycerNoticeOf(row)];
    drawn.push({ ...row, traycerNotices: run, closeToNext: true });
  }
  return drawn;
}
