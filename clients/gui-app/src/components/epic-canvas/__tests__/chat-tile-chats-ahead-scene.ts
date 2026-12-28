import { act } from "@testing-library/react";
import { vi } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { emitOpeningState } from "@/stores/chats/__tests__/opening-text-frames";
import type { ChatRowsAhead } from "@/stores/epics/open-epic/chats-ahead";
import {
  chatRowAhead,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { showsTask } from "@/stores/epics/open-epic/task-reload";
import { laneHostId } from "./chat-tile-old-history-harness";
import {
  botChat,
  cleanUpPagedTileTest,
  emitTextAhead,
  NEWEST,
  openUnlistedTile,
  type TileStream,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import { paintFrame } from "./tile-paint-support";
import { task } from "./chat-tile-opening-text-scene";

/** The oldest row the host sends at first: enough for a screen of short rows. */
export const TAIL_FROM = NEWEST - 19;
const CHAT = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };
export const CHAT_ROWS = botChat(true);

export function row(
  chatId: string,
  title: string,
  patch: Partial<ChatRowsAhead[number]>,
): ChatRowsAhead[number] {
  return chatRowAhead(
    listedChatRecord({
      chatId,
      title,
      parentChatId: null,
      ownerUserId: "owner-1",
      originHostId: laneHostId(),
      docResident: false,
    }),
    patch,
  );
}

/** The tile's chat as a bot of the task's. */
export const asBot = (): ChatRowsAhead => [
  row(CHAT_ARTIFACT.id, CHAT_ARTIFACT.name, {}),
];

/** The tile's chat as a thread of a bot's, begun from `anchorMessageId`. */
export const asThread = (
  anchorMessageId: string | undefined,
): ChatRowsAhead => [
  row("bot-7", "Release bot", {}),
  row(CHAT_ARTIFACT.id, "Dates of the release", {
    parentChatId: "bot-7",
    threadOf: "bot-7",
    anchorMessageId,
  }),
];

export const chatsShown = (): readonly string[] =>
  task()
    .store.getState()
    .chatsAhead?.flatMap(
      (ahead) => ahead.read(task().store.getState()).chats.allIds,
    ) ?? [];

/** Whether anything of the task is drawn. */
export const taskShown = (): boolean => showsTask(task().store.getState());

/** The tile, its host having sent the chat's text beside `rows`. */
export async function openOnText(
  rows: () => ChatRowsAhead,
): Promise<TileStream> {
  const stream = await openUnlistedTile();
  await sendText(stream, rows());
  return stream;
}

export async function sendText(
  stream: TileStream,
  rows: ChatRowsAhead,
): Promise<void> {
  emitTextAhead(stream, CHAT_ROWS, TAIL_FROM, rows);
  await settleLegendList();
  paintFrame();
}

export function sayState(stream: TileStream, state: "frozen" | "ended"): void {
  act(() => {
    emitOpeningState(stream.callbacks, CHAT, state);
  });
}

export function cleanUpChatsAhead() {
  vi.restoreAllMocks();
  cleanUpPagedTileTest();
}
