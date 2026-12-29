import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import {
  defaultTask,
  listOf,
  openTask,
  saved,
  type WindowTaskOptions,
} from "@/components/migration-lesson/test-support/lesson-task-rig";

export const EPOCH_ONE = "lesson-epoch-1";
export const EPOCH_TWO = "lesson-epoch-2";
export const FIRST_MIGRATED_AT = 42;
export const DUE_COPY = "What changed in this task";

export function dueLesson(
  migratedAt: number,
  hideForOtherTasks: "off" | "unset",
): EpicMigrationLesson {
  return { state: "due", migratedAt, hideForOtherTasks };
}

export function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
} {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred promise was not initialized");
  };
  let rejectPromise: (reason: Error) => void = () => {
    throw new Error("deferred promise was not initialized");
  };
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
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

export async function dueTask(
  migratedAt: number,
  hideForOtherTasks: "off" | "unset",
) {
  const task = await openTask(defaultTask());
  await task.waitForWholeList();
  await task.say(dueLesson(migratedAt, hideForOtherTasks), EPOCH_ONE);
  await waitFor(() => expect(task.windowNode()).not.toBeNull());
  return task;
}

export function boxState(): string | null {
  return screen
    .getByRole("checkbox", {
      name: "Auto-close on done in the future",
    })
    .getAttribute("data-state");
}

export function unknownChat(
  chatId: string,
  originHostId: string,
  createdAt: number,
): ChatRecordSummaryV116 {
  return {
    chatId,
    ownerUserId: "lesson-viewer",
    originHostId,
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
