import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";

/** The pool's chat record as a route or panel can open it, including a teammate's row. */
export function poolChatSummaryOf(
  epicId: string,
  row: Omit<ChatRecordSummaryV116, "ownerEpoch">,
  isOwnedByViewer: boolean,
): CloudChatSummaryV14 {
  return {
    chatKind: row.chatKind,
    threadOf: row.threadOf,
    oldHistory: row.oldHistory,
    firstMessageAt: row.firstMessageAt,
    anchorMessageId: poolAnchorMessageId(row),
    identity: {
      taskId: epicId,
      chatId: row.chatId,
      ownerUserId: row.ownerUserId,
    },
    creatorUserId:
      row.starterUserId === "system" ? undefined : row.starterUserId,
    ownerHostId: row.originHostId,
    createdAt: row.createdAt,
    visibility: row.visibility,
    title: row.title,
    isTitleEditedByUser: row.isTitleEditedByUser,
    parentChatId: row.parentChatId,
    isArchived: row.archived,
    runSettingsSummary: row.runSettingsSummary,
    metadataUpdatedAt: row.updatedAt,
    headSha256: row.head?.headSha256 ?? null,
    publishedAt: row.head?.publishedAt ?? null,
    throughRecordSeq: row.head?.throughRecordSeq ?? null,
    isOwnedByViewer,
  };
}

// Match the computer's listCloudChats projection. Only a known unwritten
// thread with a parent and no anchor evidence can state that it has no
// anchor. Older rows may leave either fact unknown.
function poolAnchorMessageId(
  row: Omit<ChatRecordSummaryV116, "ownerEpoch">,
): string | null | undefined {
  if (row.anchorMessageId !== undefined) return row.anchorMessageId;
  if (
    row.firstMessageAt === null &&
    row.chatKind === "thread" &&
    row.threadOf !== undefined &&
    (row.external
      ? row.threadOf === row.parentChatId
      : Boolean(row.parentChatId)) &&
    row.anchorAt === undefined
  )
    return null;
  return undefined;
}
