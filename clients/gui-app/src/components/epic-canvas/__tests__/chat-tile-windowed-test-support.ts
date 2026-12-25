import { act, screen } from "@testing-library/react";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";
import {
  CHAT_ARTIFACT,
  chatHarness,
  EPIC_ID,
} from "./chat-tile-queue-edit-harness";

// What a host sends of a chat it serves in parts: each message is a row of its
// own, the index names them all, and a snapshot brings the newest.

/** The rows of `messages` from `tailFrom` on, as the index of `epoch` numbers them. */
export function emitWindowedSnapshot(
  messages: readonly Message[],
  tailFrom: number,
  epoch: number,
): void {
  const frame = windowedSnapshotWith(
    { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, userId: "owner-1" },
    { role: "owner", canAct: true },
    [],
  );
  act(() => {
    chatHarness.callbacks().onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        transcriptEpoch: epoch,
        rowCount: messages.length,
        tail: {
          fromOrdinal: tailFrom,
          messages: messages.slice(tailFrom),
          events: [],
        },
      },
    });
  });
}

/** The piece of the index of `messages` that names the rows from `from` up to `to`. */
export function emitIndexPiece(
  messages: readonly Message[],
  from: number,
  to: number,
  epoch: number,
): void {
  const entries = buildRowSkeleton(
    { messages, events: [], activeTurnId: null, chatId: CHAT_ARTIFACT.id },
    transcriptPreviewProjection,
    null,
  );
  act(() => {
    chatHarness.callbacks().onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chunk: {
        epoch,
        fromOrdinal: from,
        entries: entries.slice(from, to),
        isFinal: to === messages.length,
      },
    });
  });
}

export const FIRST_EPOCH = 4;

/** The chat holds `messages`; its host sends the whole index and the rows from `tailFrom` on. */
export function emitTail(messages: readonly Message[], tailFrom: number): void {
  emitWindowedSnapshot(messages, tailFrom, FIRST_EPOCH);
  emitIndexPiece(messages, 0, messages.length, FIRST_EPOCH);
}

/** The host says that it numbers the chat's `rowCount` rows anew. */
export function emitReindexed(rowCount: number, epoch: number): void {
  act(() => {
    chatHarness.callbacks().onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      epoch,
      rowCount,
      indexRevision: 1,
      changes: [{ type: "reindexed" }],
    });
  });
}

/** The host answers what the list asked for last with the turn `message`, its first row. */
export function answerRange(message: Message): void {
  const request = chatHarness.rangeRequests.at(-1);
  if (request === undefined) throw new Error("the list asked for no row");
  act(() => {
    chatHarness.callbacks().onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      range: {
        requestId: request.requestId,
        epoch: request.epoch,
        fromOrdinal: 0,
        rowIds: ["assistant:turn-silent"],
        messages: [message],
        events: [],
        rowContext: {},
        reachedStart: true,
        reachedEnd: false,
      },
    });
  });
}

/** The places of the rows the list draws as still loading. */
export function loadingRows(): (string | undefined)[] {
  return screen
    .queryAllByTestId("chat-transcript-placeholder-row")
    .map((row) => row.dataset.ordinal);
}

/** The row of the chat a skill's name is drawn in. */
export function rowNaming(skill: string): string | undefined {
  return screen.getByText(skill).closest<HTMLElement>("[data-message-id]")
    ?.dataset.messageId;
}
