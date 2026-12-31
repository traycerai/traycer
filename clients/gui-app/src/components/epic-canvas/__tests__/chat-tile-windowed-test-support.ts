import { act, screen } from "@testing-library/react";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";
import {
  CHAT_ARTIFACT,
  chatHarness,
  EPIC_ID,
} from "./chat-tile-queue-edit-harness";

// What a host sends of a chat it serves in parts: the index names every row,
// and a snapshot brings the newest messages. `running` is the turn that still
// runs. Each message is a row of its own, but for a message steered into a turn
// and that turn, which it cuts.

const FIRST_EPOCH = 4;

function rowsOf(
  messages: readonly Message[],
  running: ChatActiveTurn | null,
): readonly RowSkeletonEntry[] {
  return buildRowSkeleton(
    {
      messages,
      events: [],
      activeTurnId: running?.turnId ?? null,
      chatId: CHAT_ARTIFACT.id,
    },
    transcriptPreviewProjection,
    null,
  );
}

/** The messages from `tailFrom` on, as the index of `epoch` numbers them. */
function emitWindowedSnapshot(
  messages: readonly Message[],
  tailFrom: number,
  epoch: number,
  running: ChatActiveTurn | null,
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
        runStatus: running === null ? "idle" : "running",
        activeTurn: running,
        turnInProgress: running !== null,
        transcriptEpoch: epoch,
        rowCount: rowsOf(messages, running).length,
        tail: {
          fromOrdinal: tailFrom,
          messages: messages.slice(tailFrom),
          events: [],
        },
      },
    });
  });
}

/** The piece of the index `rows` that names them from `from` up to `to`. */
function emitIndexPiece(
  rows: readonly RowSkeletonEntry[],
  from: number,
  to: number,
  epoch: number,
): void {
  act(() => {
    chatHarness.callbacks().onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chunk: {
        epoch,
        fromOrdinal: from,
        entries: rows.slice(from, to),
        isFinal: to === rows.length,
      },
    });
  });
}

/** The chat holds `messages`; its host sends the whole index and the messages from `tailFrom` on. */
export function emitTail(
  messages: readonly Message[],
  tailFrom: number,
  running: ChatActiveTurn | null,
): void {
  const rows = rowsOf(messages, running);
  emitWindowedSnapshot(messages, tailFrom, FIRST_EPOCH, running);
  emitIndexPiece(rows, 0, rows.length, FIRST_EPOCH);
}

/**
 * How the host numbers the rows of `messages` anew, frame by frame: it empties
 * the index, sends the messages from `tailFrom` on, and then the new index in
 * two pieces, of which the first ends after `cut` rows.
 */
export function numberedAnew(
  messages: readonly Message[],
  tailFrom: number,
  cut: number,
  running: ChatActiveTurn | null,
): readonly (() => void)[] {
  const rows = rowsOf(messages, running);
  const epoch = FIRST_EPOCH + 1;
  return [
    () => {
      act(() => {
        chatHarness.callbacks().onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          epoch,
          rowCount: rows.length,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        });
      });
    },
    () => emitWindowedSnapshot(messages, tailFrom, epoch, running),
    () => emitIndexPiece(rows, 0, cut, epoch),
    () => emitIndexPiece(rows, cut, rows.length, epoch),
  ];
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

/** What each skills line of the chat says, from the top. */
export function skillsLines(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-courier-skill-line]"),
    saidBy,
  );
}

/** What the skills lines of the chat say after each of `steps`. */
export async function skillsLinesAfterEach(
  steps: readonly (() => void)[],
): Promise<string[][]> {
  const seen: string[][] = [];
  for (const step of steps) {
    step();
    await settleLegendList();
    seen.push(skillsLines());
  }
  return seen;
}

/** Work of the bot's that the Focused view does not draw. */
export function readCall(
  blockId: string,
  timestamp: number,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp,
    toolName: "Read",
    error: null,
  };
}
