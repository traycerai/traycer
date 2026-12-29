import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";

/** A bot as its computer lists it among a task's chats. */
export function listedBotRow(bot: {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly originHostId: string;
  readonly title: string;
}): ChatRecordSummaryV116 {
  return {
    ...bot,
    chatKind: "bot",
    isTitleEditedByUser: false,
    parentChatId: null,
    parentKind: "none",
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
  };
}
