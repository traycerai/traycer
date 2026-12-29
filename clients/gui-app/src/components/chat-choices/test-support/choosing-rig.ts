import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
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
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";

export interface PlaceCase {
  readonly chatId: string;
  readonly chatName: string;
  readonly optionName: string;
  readonly tab: "A worker of" | "A thread of" | undefined;
  readonly place: ChatChoicePlace;
  readonly words: string;
  readonly openGroups: readonly string[];
}

export function keepsChoices(input: {
  readonly initial: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
  }[];
}) {
  let mark = 1;
  let current = input.initial;
  return (request: MigrationChatChoicesRequest) => {
    if (request.kind === "save" && request.mark === `m${String(mark)}`) {
      current = request.choices;
      mark += 1;
    }
    return Promise.resolve(
      choicesAnswer(
        `m${String(mark)}`,
        current.map(({ chatId, place }) => ({
          chatId,
          place,
          parentChatId: place.kind === "bot" ? null : place.botChatId,
          status: "waiting" as const,
        })),
        true,
      ),
    );
  };
}

export async function openList(chatName: string): Promise<HTMLElement> {
  fireEvent.click(
    await screen.findByRole("button", { name: `Change to… ${chatName}` }),
  );
  return screen.findByRole("listbox", { name: "Change to" });
}

export async function choose(
  chatName: string,
  optionName: string,
  tabName: "A worker of" | "A thread of" | undefined,
): Promise<void> {
  const list = await openList(chatName);
  if (tabName !== undefined)
    fireEvent.mouseDown(within(list).getByRole("tab", { name: tabName }));
  fireEvent.click(within(list).getByRole("option", { name: optionName }));
}

export function choosingLine(): string {
  return (
    screen
      .getAllByRole("status")
      .map(({ textContent }) => textContent)
      .find((text) => text.length > 0) ?? ""
  );
}

export function openWorkerGroup(name: string): void {
  const group = screen
    .getAllByRole("group", { name: "After" })
    .find((candidate) => candidate.textContent.trim().startsWith(name));
  if (group === undefined && name === "Webhook handler") {
    fireEvent.click(screen.getByRole("button", { name: /1 worker/ }));
    return;
  }
  if (group === undefined) throw new Error(`${name} was not drawn under After`);
  fireEvent.click(within(group).getByRole("button", { name: /workers/ }));
}

export async function savesAtChosenPlace(choice: PlaceCase): Promise<void> {
  const chats = choosingChats();
  const before = chats.map(({ title }) => title);
  const task = await openChoosingTask({
    chats,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  for (const group of choice.openGroups) openWorkerGroup(group);
  await choose(choice.chatName, choice.optionName, choice.tab);
  await screen.findByRole("button", { name: "Undo" });
  expect(choosingLine()).toContain(choice.words);
  const beforeText = screen
    .getAllByRole("group", { name: "Before" })
    .map(({ textContent }) => textContent.replace(/Change to…/g, ""))
    .join("");
  const titlePositions = before.map((title) => beforeText.indexOf(title));
  expect(titlePositions.every((position) => position >= 0)).toBe(true);
  expect(titlePositions).toEqual(
    [...titlePositions].sort((one, two) => one - two),
  );
  const saves = task
    .chatChoiceRequests()
    .filter(
      (
        request,
      ): request is Extract<MigrationChatChoicesRequest, { kind: "save" }> =>
        request.kind === "save",
    );
  expect(saves).toEqual([
    {
      kind: "save",
      epicId: task.epicId,
      mark: "m1",
      choices: [{ chatId: choice.chatId, place: choice.place }],
    },
  ]);
}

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
