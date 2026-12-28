import { waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { listCloudChatsResponseV17Schema } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  defaultTask,
  HOST_ID,
  openTask,
  type ComputerChatsResponse,
  type MigrationChatChoicesRequest,
  type MigrationChatChoicesResponse,
  type OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";

export const CHOOSING_TASK_ID = "migration-wait-choosing-task";

export function choosingChats(): ChatDuringMigration[] {
  return [
    entry({
      chatId: "stripe",
      title: "Plan the Stripe move",
      parentChatId: null,
      role: { kind: "bot" },
      createdAt: 0,
      canChoose: true,
    }),
    entry({
      chatId: "webhook",
      title: "Webhook handler",
      parentChatId: "stripe",
      role: { kind: "agent" },
      createdAt: 1,
      canChoose: true,
    }),
    entry({
      chatId: "tests",
      title: "Webhook tests",
      parentChatId: "webhook",
      role: { kind: "agent" },
      createdAt: 2,
      canChoose: true,
    }),
    entry({
      chatId: "cart",
      title: "Cart totals service",
      parentChatId: "stripe",
      role: { kind: "agent" },
      createdAt: 3,
      canChoose: true,
    }),
    entry({
      chatId: "idempotency",
      title: "BTW - what is an idempotency key",
      parentChatId: "stripe",
      role: null,
      createdAt: 4,
      canChoose: true,
    }),
    entry({
      chatId: "checkout",
      title: "Checkout page redesign",
      parentChatId: null,
      role: { kind: "bot" },
      createdAt: 5,
      canChoose: true,
    }),
    entry({
      chatId: "review",
      title: "Review the payment form",
      parentChatId: "checkout",
      role: { kind: "agent" },
      createdAt: 6,
      canChoose: true,
    }),
    entry({
      chatId: "load",
      title: "Load test",
      parentChatId: null,
      role: { kind: "bot" },
      createdAt: 7,
      canChoose: true,
    }),
    entry({
      chatId: "refund",
      title: "Refund edge cases",
      parentChatId: null,
      role: { kind: "bot" },
      createdAt: 8,
      canChoose: true,
    }),
  ];
}

function entry(
  input: Omit<ChatDuringMigration, "archived">,
): ChatDuringMigration {
  return {
    chatId: input.chatId,
    title: input.title,
    parentChatId: input.parentChatId,
    role: input.role,
    createdAt: input.createdAt,
    archived: false,
    canChoose: input.canChoose,
  };
}

function cloudRows(
  chats: readonly ChatDuringMigration[],
): CloudChatSummaryV17[] {
  return chats.map((chat) => ({
    ...cloudRowOwnedBy({
      taskId: CHOOSING_TASK_ID,
      chatId: chat.chatId,
      ownerUserId: "lesson-viewer",
      isOwnedByViewer: true,
      ownerHostId: "lesson-host",
    }),
    createdAt: chat.createdAt,
    parentChatId: chat.parentChatId,
    title: chat.title,
    isArchived: chat.archived,
    publicId: null,
  }));
}

export async function openChoosingTask(options: {
  readonly chats: readonly ChatDuringMigration[];
  readonly supportsChoices?: boolean;
  readonly chatChoicesAnswer: (
    request: MigrationChatChoicesRequest,
  ) => Promise<MigrationChatChoicesResponse>;
}): Promise<OpenedTask> {
  const { chats, chatChoicesAnswer } = options;
  const methods = [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"];
  if (options.supportsChoices !== false) methods.push("epic.chatChoices");
  recordNegotiatedHostMethods(HOST_ID, methods);
  const parsedCloudList = listCloudChatsResponseV17Schema.parse({
    chats: cloudRows(chats),
  });
  const task = await openTask({
    ...defaultTask(),
    epicId: CHOOSING_TASK_ID,
    firstFrameIsMigration: true,
    cloudListAnswer: () => Promise.resolve(parsedCloudList),
    computerChatsAnswer: () => Promise.resolve(computerAnswer(chats)),
    chatChoicesAnswer,
  });
  await task.saySnapshot(undefined, "choosing-wait-first", {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  await task.saySnapshot({ state: "expected" }, "choosing-wait-next", {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  await waitFor(() => {
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
  });
  return task;
}

function computerAnswer(
  chats: readonly ChatDuringMigration[],
): Extract<ComputerChatsResponse, { readonly kind: "chats" }> {
  return {
    kind: "chats",
    epicId: CHOOSING_TASK_ID,
    ownerUserId: "lesson-viewer",
    chats: [...chats],
  };
}
