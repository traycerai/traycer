import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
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
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  activityPost,
  indexedIssue,
} from "./chat-activity-navigation-fixtures";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  rowOf,
  scene,
  sceneIdentity,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { advanceLegendListFrames } from "./legend-list-test-environment";

/**
 * While the host numbers a chat's rows anew, the list draws a saved picture of
 * the rows on screen. The rail lists the whole chat throughout.
 */

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
});

function exchanges(from: number, to: number): ChatMessage[] {
  return Array.from({ length: to - from }, (_, index) => {
    const n = from + index;
    return [
      userRow(n * 2, `Question ${String(n)}`, 1_000 + n * 10),
      bubbleRow(n * 2 + 1, `Answer ${String(n)}`, 1_001 + n * 10, false),
    ];
  }).flat();
}

/** People's messages from a service, which the bots view folds into one line. */
function foldedPosts(createdAt: number): ChatMessage[] {
  return [200, 201, 202].map((index) => ({
    ...activityPost(index),
    createdAt,
  }));
}

function entriesOf(rows: readonly ChatMessage[]): RowSkeletonEntry[] {
  return rows.map((row) => ({
    ...(row.externalMessage ? indexedIssue(row) : skeletonEntry(row.id)),
    role: row.role,
    createdAt: row.createdAt,
  }));
}

/** The complete index of `rows`, with every body but `missing`. */
function indexed(
  rows: readonly ChatMessage[],
  missing: string | null,
): TranscriptWindow {
  return windowOf({
    rowCount: rows.length,
    spans: rows.flatMap((row, ordinal) =>
      row.id === missing ? [] : [span(ordinal, [row.id])],
    ),
    skeleton: entriesOf(rows),
    skeletonComplete: true,
    invalidated: false,
  });
}

function rail(): { turns: string[]; current: string[] } {
  const ticks = screen.getAllByTestId("chat-turn-minimap-tick");
  const ids = (from: readonly HTMLElement[]): string[] =>
    from.map((tick) => tick.dataset.messageId ?? "");
  return {
    turns: ids(ticks),
    current: ids(ticks.filter((tick) => tick.dataset.active === "true")),
  };
}

async function scrollTo(top: number): Promise<void> {
  const list = screen.getByTestId("chat-messages-scroll");
  await act(async () => {
    list.scrollTop = top;
    fireEvent.scroll(list);
    await advanceLegendListFrames(1);
  });
  await settle();
}

const askedIn = (rows: readonly ChatMessage[]): string[] =>
  rows
    .filter((row) => row.role === "user" && !row.externalMessage)
    .map((row) => row.id);

describe("the turn rail while the chat's index is replaced", () => {
  it.each([
    {
      place: "at the end",
      rows: [
        ...exchanges(0, 10),
        ...foldedPosts(1_098),
        bubbleRow(300, "Last answer", 2_000, false),
      ],
      top: null,
      current: "message-18",
    },
    {
      place: "scrolled up",
      rows: [...exchanges(0, 5), ...foldedPosts(1_048), ...exchanges(5, 14)],
      top: 600,
      current: "message-8",
    },
  ])(
    "holds still beside a line that folds a service's messages, $place",
    async ({ rows, top, current }) => {
      const complete = indexed(rows, null);
      const view = mount({ ...scene(null, rows), transcriptWindow: complete });
      await settle();
      if (top !== null) await scrollTo(top);
      const expected = { turns: askedIn(rows), current: [current] };
      expect(rail()).toEqual(expected);

      let window = applyIndexChange(complete, {
        epoch: complete.epoch + 1,
        rowCount: rows.length,
        indexRevision: 0,
        changes: [{ type: "reindexed" }],
        activeTurnId: null,
      });
      view.update({ transcriptWindow: window });
      await settle();
      expect(rail()).toEqual(expected);

      // The first piece ends before the folded messages.
      for (const [from, to] of [
        [0, 4],
        [4, rows.length],
      ]) {
        window = applySkeletonChunk(window, {
          epoch: window.epoch,
          fromOrdinal: from,
          entries: entriesOf(rows).slice(from, to),
          isFinal: to === rows.length,
        });
        view.update({ transcriptWindow: window });
        await settle();
        expect(rail()).toEqual(expected);
      }
    },
  );

  it.each([
    { place: "at the end", top: null, missing: 27, current: "message-26" },
    { place: "scrolled up", top: 600, missing: 9, current: "message-8" },
  ])(
    "keeps every turn and the marker over a picture of the rows on screen, $place",
    async ({ top, missing, current }) => {
      const rows = exchanges(0, 14);
      const screenScope = {};
      const view = mount({
        ...scene(null, rows),
        transcriptWindow: { ...indexed(rows, null), screenScope },
      });
      await settle();
      if (top !== null) await scrollTo(top);
      const expected = { turns: askedIn(rows), current: [current] };
      expect(rail()).toEqual(expected);

      const gone = rows[missing].id;
      view.update({
        messages: rows.filter((row) => row.id !== gone),
        transcriptWindow: { ...indexed(rows, gone), screenScope },
      });
      await settle();
      // The picture holds only the rows around the reader.
      expect(rowOf("message-0")).toBeNull();
      expect(rail()).toEqual(expected);
    },
  );
});
