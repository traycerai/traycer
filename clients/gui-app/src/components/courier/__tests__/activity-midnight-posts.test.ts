import { activityTargetKey } from "../outside-fold-open";
import { describe, expect, it } from "vitest";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { event } from "@/components/courier/__tests__/courier-webhook-folds-support";
import {
  asListed,
  drawRun,
  drawWorker,
  outsideRow,
  ownerRow,
  posted,
  priya,
  reply,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import {
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { windowOf } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";

const midnight = new Date(2026, 11, 12).getTime();
const turnId = "turn-midnight";

interface Scene {
  readonly messages: readonly Message[];
  readonly events: readonly ChatEvent[];
}

function scene(includeCrossingPost: boolean): Scene {
  const ask = outsideRow(priya("ask", midnight - 10_000));
  const blocks = [
    posted("p", midnight - 3_000, "ask"),
    posted("q", midnight - 1_000, "ask"),
    ...(includeCrossingPost ? [posted("r", midnight + 1_000, "ask")] : []),
  ];
  const assistant = turn(turnId, midnight - 5_000, blocks);
  const next = outsideRow(priya("next", midnight + 7_000));
  return {
    messages: [ask, assistant, next],
    events: [
      event("turn.started", turnId, "ask", midnight - 5_000),
      event("turn.completed", turnId, null, midnight + 6_000),
    ],
  };
}

function skeletonOf(input: Scene): readonly RowSkeletonEntry[] {
  return buildRowSkeleton(
    {
      chatId: "chat-midnight",
      activeTurnId: null,
      messages: [...input.messages],
      events: input.events,
    },
    transcriptPreviewProjection,
    null,
  );
}

function folded(
  rows: readonly TranscriptListRow[],
  rendered: readonly ChatMessage[],
  skeleton: readonly RowSkeletonEntry[],
  opened: ReadonlySet<string>,
): FoldedOutsideRows {
  return foldOutsideActivity({
    rows,
    turnEvents: outsideTurnEvents(rendered),
    skeleton,
    opened,
  });
}

function postsByLine(result: FoldedOutsideRows) {
  return [...result.lines.values()].map((line) =>
    line.conversations.flatMap((conversation) =>
      conversation.parts.flatMap((part) =>
        part.post === null ? [] : [part.post.blockId],
      ),
    ),
  );
}

describe("outside posts across local midnight", () => {
  it("separates midnight from a required send in the same turn", () => {
    const input = scene(true);
    const messages = [
      input.messages[0],
      turn(turnId, midnight - 5000, [
        posted("early", midnight - 3000, "ask"),
        posted("late", midnight + 2000, "unrelated"),
        { ...reply("must", midnight + 3000, "ask"), reading: "must_read" },
      ]),
      input.messages[2],
    ];
    const skeleton = skeletonOf({ ...input, messages });
    for (const source of [
      drawWorker(messages, []),
      drawRun(
        messages,
        { events: input.events, activeTurn: null },
        [],
        asListed,
      ),
    ]) {
      const result = folded(
        source.listed,
        source.rendered,
        skeleton,
        new Set(),
      );
      expect(result.rows).toHaveLength(4);
      expect(new Set(result.rows.map((row) => row.key)).size).toBe(4);
      expect(result.lines.size).toBe(3);
    }
  });

  it.each([false, true])(
    "keeps line identities and open state through hydration (crossing post: %s)",
    (includeCrossingPost) => {
      const input = scene(includeCrossingPost);
      const skeleton = skeletonOf(input);
      const window = windowOf({
        rowCount: skeleton.length,
        spans: [],
        skeleton,
        skeletonComplete: true,
        invalidated: false,
      });
      const coldRows = transcriptListRows({
        window,
        rendered: [],
        projected: [],
        splitLongTurns: true,
        oldHistory: null,
      });
      const cold = folded(coldRows, [], skeleton, new Set());
      const coldLines = [...cold.lines.values()];
      expect(coldLines).toHaveLength(2);
      const [firstLine, secondLine] = coldLines;
      const postParts = firstLine.conversations[0].parts.filter(
        (part) => part.post !== null,
      );
      const expectedPosts = includeCrossingPost ? ["p", "q", "r"] : ["p", "q"];
      expect(new Set(postParts.map((part) => part.row.key)).size).toBe(
        expectedPosts.length,
      );
      expect(postsByLine(cold)).toEqual([expectedPosts, []]);
      for (const source of [
        drawWorker(input.messages, []),
        drawRun(
          input.messages,
          { events: input.events, activeTurn: null },
          [],
          asListed,
        ),
      ]) {
        const loaded = folded(
          source.listed,
          source.rendered,
          skeleton,
          new Set([secondLine.id]),
        );
        expect([...loaded.lines.keys()]).toEqual([...cold.lines.keys()]);
        expect(postsByLine(loaded)).toEqual([expectedPosts, []]);
        expect(
          loaded.rows.some(
            (row) =>
              row.kind === "hydrated" &&
              row.activity?.line.id === secondLine.id &&
              row.activity.open,
          ),
        ).toBe(true);
      }
    },
  );
});

it("locates a reused post id in its own turn", () => {
  const source = drawWorker(
    [
      turn("first", midnight, [posted("dup", midnight, null)]),
      ownerRow("between", midnight + 1),
      turn("next", midnight + 2, [posted("dup", midnight + 2, null)]),
    ],
    [],
  );
  const result = folded(source.listed, source.rendered, [], new Set());
  const ids = [...result.lines.keys()];
  expect(ids).toHaveLength(2);
  expect(
    ["first", "next"].map(
      (turnId) =>
        result.targets.get(activityTargetKey("assistant:" + turnId, "dup"))
          ?.line,
    ),
  ).toEqual(ids);
});
