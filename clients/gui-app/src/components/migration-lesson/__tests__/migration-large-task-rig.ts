import { afterEach, beforeEach, expect, vi } from "vitest";
import { cleanup, waitFor } from "@testing-library/react";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import {
  HOST_ID,
  defaultTask,
  listOf,
  openTask,
  saved,
  type OpenedTask,
  type WindowTaskOptions,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useRoleChangeStore } from "@/lib/chat-role-change/role-change-store";

export { HOST_ID, openTask };
export type { OpenedTask };

export const FIRST_MIGRATED_AT = 42;
const EPOCH = "lesson-epoch-1";

const unknownWords = vi.hoisted(() => ({
  openThere: "Open this task there to update it." as string | null,
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));
vi.mock("@/components/task-bots/task-panel/use-not-updated-words", () => ({
  useNotUpdatedWords: () => ({
    line: "Not updated yet",
    notice: "",
    openThere: unknownWords.openThere,
  }),
}));

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useRoleChangeStore.setState(useRoleChangeStore.getInitialState(), true);
  window.localStorage.clear();
  vi.restoreAllMocks();
  useWhatsNewStore.getState().close();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  unknownWords.openThere = "Open this task there to update it.";
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1024,
  });
});

export function unknownChat(
  chatId: string,
  createdAt: number,
): ChatRecordSummaryV116 {
  return {
    chatId,
    ownerUserId: "lesson-viewer",
    originHostId: HOST_ID,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    parentKind: "none",
    createdAt,
    updatedAt: createdAt + 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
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

export function taskWithChats(
  chats: readonly ChatRecordSummaryV116[],
): WindowTaskOptions {
  return {
    ...defaultTask(),
    ignoreCloseAbort: false,
    epicId: undefined,
    firstFrameIsMigration: false,
    listAnswer: () => Promise.resolve(listOf(chats)),
    cloudListAnswer: () => Promise.resolve({ chats: [] }),
    closeAnswer: () => Promise.resolve(saved()),
  };
}

export async function showLesson(
  task: OpenedTask,
  migratedAt: number,
): Promise<void> {
  await task.waitForWholeList();
  await task.say({ state: "due", migratedAt, hideForOtherTasks: "off" }, EPOCH);
  await waitFor(() => expect(task.windowNode()).not.toBeNull());
}

export function bot(index: number): ChatRecordSummaryV116 {
  return {
    ...unknownChat(`search bot ${String(index)}`, 1),
    chatKind: "bot",
    oldHistory: { version: 1, state: "unfolded" },
  };
}

export function oldWorker(
  chatId: string,
  createdAt: number,
  parentChatId: string,
  parentKind: ChatRecordSummaryV116["parentKind"],
): ChatRecordSummaryV116 {
  return {
    ...unknownChat(chatId, createdAt),
    parentChatId,
    parentKind,
    chatKind: "agent",
    archived: false,
    archivedAt: null,
    oldHistory: {
      version: 1,
      state: "unfolded",
      parentBefore: parentChatId,
    },
  };
}
