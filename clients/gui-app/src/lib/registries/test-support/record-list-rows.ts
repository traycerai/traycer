/**
 * Rows of the host's chat list, as a store's `applyChatRecords` takes them.
 * Free of module side effects, so a suite that mocks the canvas store can
 * import them.
 */
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";

/** One row of the host's chat list, as `applyChatRecords` takes it. */
export function chatListRow(
  chatId: string,
  title: string,
  revision: number,
): ChatRecordSummaryV17 {
  return {
    chatId,
    ownerUserId: "user-a",
    originHostId: "test-host",
    title,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: revision + 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
  };
}
