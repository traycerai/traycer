import type { SendableEpicCreate } from "@/lib/composer/message-files";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { NEW_TASK_PRESTART_TARGET } from "@/lib/epics/new-chat-prestart";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import type { DraftSubmissionAttempt } from "@/stores/home/draft-runtime-registry";
import type { TaskBeginInput, TaskLaunchIds } from "@/stores/home/pending-task";
import { pendingTaskStores } from "@/stores/home/pending-task-stores";

/** What a Send of a new task is made of, for the tests that start one directly. */
export const SENDING_HOST_ID = "host-1";
export const SENDING_USER_ID = "user-1";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

export function textDocument(value: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

/** The input of a press that saves its first message's record in the real handoff store. */
export function sendingBeginInput(content: JsonContent): TaskBeginInput {
  return {
    content,
    hostId: SENDING_HOST_ID,
    account: { type: "PERSONAL" },
    userId: SENDING_USER_ID,
    launch: {
      target: NEW_TASK_PRESTART_TARGET,
      settings: SETTINGS,
      workspaceMode: "inherit",
      worktreeIntent: null,
      workspaceFolders: [],
    },
    takeLaunchIds: () => ({
      epicId: crypto.randomUUID(),
      chatId: crypto.randomUUID(),
      close: () => undefined,
    }),
    saveHandoff: (ids: TaskLaunchIds) => {
      useInitialChatHandoffStore.getState().register({
        hostId: SENDING_HOST_ID,
        userId: SENDING_USER_ID,
        epicId: ids.epicId,
        chatId: ids.chatId,
        content,
        settings: SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: true,
        messageId: ids.messageId,
        clientActionId: ids.clientActionId,
        createdAt: 1,
        unsent: true,
      });
      return true;
    },
    stores: pendingTaskStores,
  };
}

/** The attempt a press of `draftId` carries, which has not created anything yet. */
export function sendingAttempt(
  draftId: string,
  content: JsonContent,
): DraftSubmissionAttempt {
  return {
    id: "attempt-1",
    draftId,
    content,
    contentRevision: 1,
    placement: {
      refKey: `draft:${draftId}`,
      activeItemId: null,
      focusedRefKey: null,
      layoutRevision: "test",
    },
    attachmentRoots: new Set(),
    abortController: new AbortController(),
    settlementGeneration: 0,
    onSettled: null,
    createStarted: false,
  };
}

export const CREATE_REQUEST: SendableEpicCreate = {
  epic: {
    id: "epic-lost",
    title: "Epic",
    initialUserPrompt: "hello",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "active",
    createdAt: 1,
    updatedAt: 1,
    createdBy: "user-1",
    version: "1",
  },
  repoIdentifiers: [],
  workspaces: [],
  owner: null,
  chat: null,
};
