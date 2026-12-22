import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";

/** One `epic.listCloudChats` row: whose chat it is and which computer owns it. */
export function cloudRowOwnedBy(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly isOwnedByViewer: boolean;
  readonly ownerHostId: string;
}): CloudChatSummary {
  return {
    identity: {
      taskId: input.taskId,
      chatId: input.chatId,
      ownerUserId: input.ownerUserId,
    },
    ownerHostId: input.ownerHostId,
    createdAt: 0,
    visibility: "task",
    title: "Bot",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 0,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: input.isOwnedByViewer,
  };
}
