import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { TaskLive } from "../../../live/directory/task";
import { UNKNOWN_SYNC } from "../../../live/directory/task-sync";

export const HOST = "host-here";
export const VIEWER = "viewer";

export function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    threadOf: null,
    chatKind: "bot",
    parentKind: "none",
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST,
    userId: VIEWER,
    starterUserId: null,
    pendingMove: false,
    ...overrides,
  };
}

export function thread(
  id: string,
  bot: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, {
    chatKind: "thread",
    threadOf: bot,
    parentId: bot,
    parentKind: "chat",
    ...overrides,
  });
}

export function worker(
  id: string,
  parent: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, {
    chatKind: "agent",
    parentId: parent,
    parentKind: "chat",
    ...overrides,
  });
}

export function cloudChat(
  chatId: string,
  overrides: Partial<CloudChatSummaryV16>,
): CloudChatSummaryV16 {
  return {
    identity: { taskId: "task", chatId, ownerUserId: "teammate" },
    ownerHostId: "their-host",
    createdAt: 1,
    visibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind: "bot",
    ...overrides,
  };
}

export function taskLive(overrides: Partial<TaskLive>): TaskLive {
  return {
    status: "ready",
    error: null,
    sessionHostId: HOST,
    role: "owner",
    deleted: false,
    migration: { status: "idle", phase: null, chunksDone: 0, chunksTotal: 0 },
    rows: [],
    census: {
      chats: { byId: {}, allIds: [] },
      chatMigration: {
        generation: null,
        seq: null,
        result: null,
        lastFinished: null,
        running: null,
      },
    },
    uncheckedChatIds: [],
    activity: EMPTY_EPIC_AGENT_ACTIVITY,
    needsYou: new Map(),
    failures: new Map(),
    unreadReplies: new Map(),
    cloudChats: [],
    cloudStatus: "ready",
    botOrder: null,
    botOrderEdit: null,
    sync: UNKNOWN_SYNC,
    artifactSync: null,
    accessLost: false,
    deletedBy: null,
    refusal: null,
    ...overrides,
  };
}
