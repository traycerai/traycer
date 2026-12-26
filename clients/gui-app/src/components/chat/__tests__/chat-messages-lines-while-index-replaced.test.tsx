import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  scene,
  sendTool,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  applyIndexChange,
  applySkeletonChunk,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

/**
 * A bot's silent turns share one line. While the host numbers the chat's rows
 * anew, the window has no index until the new one has come, piece by piece.
 */

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const MORNING = new Date(2026, 11, 21, 7, 0).getTime();
const at = (minute: number): number => MORNING + minute * 60_000;

/** A turn that says nothing to the person and holds `more`. */
function silentTurn(
  index: number,
  more: readonly MessageSegment[],
): ChatMessage {
  const row = proseRow(index, "Internal pass", at(index), false);
  return {
    ...row,
    id: assistantRowId(`turn-${String(index)}`),
    segments: [...row.segments, ...more],
  };
}

/** The bot's chat: a greeting, then three silent turns with what `holds` gives each. */
function chatWith(
  holds: (index: number) => readonly MessageSegment[],
): readonly ChatMessage[] {
  return [
    userRow(0, "Get to work", at(0)),
    bubbleRow(1, "On it.", at(1), false),
    ...[2, 3, 4].map((index) => silentTurn(index, holds(index))),
  ];
}

const changeIn = (index: number): WorkerSkillChange =>
  workerChange(`skill-${String(index)}`, at(index) + 1_000);

const LINES: readonly (readonly [
  string,
  readonly ChatMessage[],
  readonly WorkerSkillChange[],
])[] = [
  ["the workers' changes", chatWith(() => []), [2, 3, 4].map(changeIn)],
  [
    "the bot's own skill changes",
    chatWith((index) => [
      {
        ...sendTool(`own-${String(index)}`, ""),
        agentMessageSend: null,
        startedAt: at(index),
        skillChange: changeIn(index).change,
      },
    ]),
    [],
  ],
  [
    "documents",
    chatWith((index) => [
      {
        id: `operation-${String(index)}`,
        kind: "artifact_operation",
        operation: "update",
        artifactKind: "ticket",
        artifactId: `ticket-${String(index)}`,
        title: `Ticket ${String(index)}`,
        change: null,
        changedAt: at(index),
      },
    ]),
    [],
  ],
];

function entriesOf(rows: readonly ChatMessage[]): RowSkeletonEntry[] {
  return rows.map((row) => ({
    ...skeletonEntry(row.id),
    role: row.role,
    createdAt: row.createdAt,
  }));
}

/** Every line and every row the list draws, loading ones too, from the top. */
function drawn(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-courier-skill-line], [data-courier-documents-line], [data-row-key], [data-testid='chat-transcript-placeholder-row']",
    ),
    (node) => node.dataset.rowKey ?? `${node.tagName} ${node.textContent}`,
  );
}

describe.each(LINES)(
  "one line of %s over three silent turns",
  (_what, rows, workerSkillChanges) => {
    it("stays one while the chat's index is replaced", async () => {
      const indexed = windowOf({
        rowCount: rows.length,
        spans: rows.map((row, ordinal) => span(ordinal, [row.id])),
        skeleton: entriesOf(rows),
        skeletonComplete: true,
        invalidated: false,
      });
      const mounted = mount({
        ...scene(null, rows),
        transcriptWindow: indexed,
        workerSkillChanges,
      });
      const drawnIn = async (
        transcriptWindow: TranscriptWindow,
      ): Promise<string[]> => {
        act(() => {
          mounted.update({ transcriptWindow });
        });
        await settle();
        return drawn();
      };
      const before = await drawnIn(indexed);
      expect(
        document.querySelectorAll(
          "[data-courier-skill-line], [data-courier-documents-line]",
        ),
      ).toHaveLength(1);

      const emptied = applyIndexChange(indexed, {
        epoch: indexed.epoch + 1,
        rowCount: rows.length,
        indexRevision: 0,
        changes: [{ type: "reindexed" }],
        activeTurnId: null,
      });
      expect(await drawnIn(emptied)).toEqual(before);
      // The first piece ends inside the line.
      const begun = applySkeletonChunk(emptied, {
        epoch: emptied.epoch,
        fromOrdinal: 0,
        entries: entriesOf(rows.slice(0, 3)),
        isFinal: false,
      });
      expect(await drawnIn(begun)).toEqual(before);
      const complete = applySkeletonChunk(begun, {
        epoch: emptied.epoch,
        fromOrdinal: 3,
        entries: entriesOf(rows.slice(3)),
        isFinal: true,
      });
      expect(await drawnIn(complete)).toEqual(before);
    });
  },
);
