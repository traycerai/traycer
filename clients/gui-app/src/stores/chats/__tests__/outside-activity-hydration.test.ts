import {
  drawRun,
  DAY_ONE,
  IDLE,
  asListed,
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { rowSkeletonOf } from "./paged-chat-frames";
import { windowOf } from "./transcript-list-rows-fixtures";
import { assert, describe, expect, it } from "vitest";
import type {
  OutsidePost,
  RowSkeletonEntry,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { foldOutsideActivity } from "@/components/courier/courier-outside-folds";
import { conversationId } from "@/components/courier/outside-fold-open";
import {
  emptyTranscriptWindow,
  planTranscriptHydration,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  activityOrdinalRange,
  transcriptListRows,
  visibleOrdinalRange,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

const ROW_COUNT = 20_000;
const EVENT_COUNT = 300;
const ANSWERED_COUNT = 100;
const FIRST_EVENT_ORDINAL = 100;
const EVENT_STRIDE = 50;
const DAY_START = Date.UTC(2026, 5, 1);

function providerFor(event: number): string {
  if (event % 3 === 0) return "slack";
  if (event % 3 === 1) return "github";
  return "sentry";
}

function quietRow(ordinal: number): TranscriptListRow {
  const id = `quiet-${String(ordinal)}`;
  return {
    kind: "hydrated",
    key: id,
    ordinal,
    part: null,
    model: {
      id,
      role: "assistant",
      content: "",
      segments: [],
      structuredContent: null,
      attachments: [],
      settings: null,
      createdAt: DAY_START + ordinal,
      completedAt: null,
      stopped: null,
      persistentMessageId: null,
      senderLabel: null,
      assistantMeta: null,
      statusLabel: null,
      agentSenderInfo: null,
      agentMessage: null,
      runState: null,
      sessionAnchor: null,
      steerBadge: null,
    },
  };
}

function makeIndex(): {
  readonly rows: TranscriptListRow[];
  readonly skeleton: RowSkeletonEntry[];
  readonly latePostOrdinal: number;
  readonly latePost: NonNullable<RowSkeletonEntry["outside"]>;
} {
  const skeleton: RowSkeletonEntry[] = Array.from(
    { length: ROW_COUNT },
    (_, ordinal) => ({
      rowId: `row-${String(ordinal)}`,
      createdAt: DAY_START + ordinal,
      role: "assistant",
      byteLength: 0,
      bodyDigest: `digest-${String(ordinal)}`,
    }),
  );
  const rowKinds = new Map<number, "arrival" | "post" | "end" | "mixed">();
  let latePostOrdinal = ROW_COUNT - 2;
  let latePost: NonNullable<RowSkeletonEntry["outside"]> = { kind: "end" };

  for (let event = 0; event < EVENT_COUNT; event += 1) {
    const ordinal = FIRST_EVENT_ORDINAL + event * EVENT_STRIDE;
    const messageId = `outside-${String(event)}`;
    const provider = providerFor(event);
    skeleton[ordinal] = {
      ...skeleton[ordinal],
      role: "user",
      outside: {
        kind: "arrival",
        provider,
        placeId: `${provider}-place-${String(event)}`,
        name: `${provider} place ${String(event)}`,
        conversation: `conversation-${String(event)}`,
        messageId,
        category: "message",
        count: 1,
        replyable: true,
        activity: "ended",
        at: DAY_START + ordinal,
      },
    };
    rowKinds.set(ordinal, "arrival");

    if (event < ANSWERED_COUNT) {
      const postOrdinal = ordinal + 1;
      const post: NonNullable<RowSkeletonEntry["outside"]> = {
        kind: "work",
        outsideOnly: true,
        posts: [
          {
            provider,
            placeId: `${provider}-place-${String(event)}`,
            name: `${provider} place ${String(event)}`,
            conversation: `conversation-${String(event)}`,
            blockId: `post-${String(event)}`,
            status: event === ANSWERED_COUNT - 1 ? "checking" : "posted",
            answers: messageId,
            at: DAY_START + postOrdinal,
          },
        ],
      };
      skeleton[postOrdinal] = {
        ...skeleton[postOrdinal],
        outside: post,
      };
      rowKinds.set(postOrdinal, "post");
      if (event === ANSWERED_COUNT - 1) {
        latePost = post;
        latePostOrdinal = postOrdinal;
      }
    }
  }

  for (const ordinal of [5_025, 10_025, 15_025]) {
    skeleton[ordinal] = { ...skeleton[ordinal], outside: { kind: "end" } };
    rowKinds.set(ordinal, "end");
  }
  const mixedOrdinal = 12_525;
  skeleton[mixedOrdinal] = {
    ...skeleton[mixedOrdinal],
    outside: { kind: "mixed", outsideOnly: false },
  };
  skeleton[mixedOrdinal + 1] = {
    ...skeleton[mixedOrdinal + 1],
    outside: { kind: "end" },
  };
  rowKinds.set(mixedOrdinal, "mixed");
  rowKinds.set(mixedOrdinal + 1, "end");

  skeleton[latePostOrdinal] = {
    ...skeleton[latePostOrdinal],
    outside: latePost,
  };
  rowKinds.set(latePostOrdinal, "post");

  const rows: TranscriptListRow[] = skeleton.map((entry, ordinal) => {
    const kind = rowKinds.get(ordinal);
    if (
      kind === "arrival" ||
      kind === "post" ||
      kind === "end" ||
      kind === "mixed"
    ) {
      return {
        kind: "placeholder",
        key: entry.rowId,
        ordinal,
        entry,
        provenance: "index",
      };
    }
    return quietRow(ordinal);
  });
  return { rows, skeleton, latePostOrdinal, latePost };
}

function completeWindow(
  skeleton: readonly RowSkeletonEntry[],
): TranscriptWindow {
  const tail = skeleton.at(-1);
  if (tail === undefined) throw new Error("Expected a skeleton tail");
  return {
    ...emptyTranscriptWindow(),
    rowCount: skeleton.length,
    skeleton,
    skeletonComplete: true,
    skeletonStreamCoveredThrough: skeleton.length,
    spans: [
      {
        fromOrdinal: skeleton.length - 1,
        rowIds: [tail.rowId],
        rowContext: {},
        messageIds: [],
        eventIds: [],
        contextBytes: 0,
      },
    ],
  };
}

function activityDemands(rows: readonly TranscriptListRow[]): number[] {
  return rows.flatMap((row) =>
    row.kind === "hydrated" ? (row.activity?.demand ?? []) : [],
  );
}

describe("outside activity in a long indexed transcript", () => {
  it("keeps exact counts across scrolls, mixed rows, and a late answer while closed lines demand no bodies", () => {
    const { rows, skeleton, latePostOrdinal, latePost } = makeIndex();
    const closed = foldOutsideActivity({
      rows,
      turnEvents: new Map(),
      opened: new Set(),
      skeleton,
    });
    const lines = [...closed.lines.values()];

    expect(lines).toHaveLength(5);
    expect(lines.reduce((count, line) => count + line.count, 0)).toBe(
      EVENT_COUNT,
    );
    expect(lines.reduce((count, line) => count + line.answered, 0)).toBe(
      ANSWERED_COUNT - 1,
    );
    expect(lines.reduce((count, line) => count + line.unanswered, 0)).toBe(
      EVENT_COUNT - ANSWERED_COUNT,
    );
    expect(new Set(lines.flatMap((line) => line.providers))).toEqual(
      new Set(["slack", "github", "sentry"]),
    );

    const heads = closed.rows.filter(
      (row) => row.kind === "hydrated" && row.activity?.content.kind === "head",
    );
    expect(heads.length).toBe(lines.length);
    const first = heads.at(0);
    const last = heads.at(-1);
    if (first === undefined || last === undefined)
      throw new Error("Expected activity line heads");
    const firstHead = closed.rows.indexOf(first);
    const lastHead = closed.rows.indexOf(last);
    const beforeScroll = visibleOrdinalRange(
      closed.rows,
      firstHead,
      firstHead + 1,
    );
    const afterScroll = visibleOrdinalRange(
      closed.rows,
      lastHead,
      lastHead + 1,
    );
    expect(beforeScroll).toBe(null);
    expect(afterScroll).toBe(null);
    expect(activityDemands(closed.rows)).toEqual([]);
    expect(planTranscriptHydration(completeWindow(skeleton), null, [])).toBe(
      null,
    );

    const latePostEntry = skeleton[latePostOrdinal];
    const checking = latePostEntry.outside;
    expect(checking).toEqual(latePost);
    if (latePost.kind !== "work") throw new Error("Expected the checking post");
    skeleton[latePostOrdinal] = {
      ...latePostEntry,
      outside: {
        ...latePost,
        posts: latePost.posts?.map((post): OutsidePost => ({
          ...post,
          status: "posted",
        })),
      },
    };
    const answered = foldOutsideActivity({
      rows: rows.map((row) =>
        row.kind === "placeholder" && row.ordinal === latePostOrdinal
          ? { ...row, entry: skeleton[latePostOrdinal] }
          : row,
      ),
      turnEvents: new Map(),
      opened: new Set(),
      skeleton,
    });
    expect(
      [...answered.lines.values()].reduce(
        (count, line) => count + line.answered,
        0,
      ),
    ).toBe(ANSWERED_COUNT);
  });

  it("hydrates only the previews shown by opened lines", () => {
    const { rows, skeleton } = makeIndex();
    const closed = foldOutsideActivity({
      rows,
      turnEvents: new Map(),
      opened: new Set(),
      skeleton,
    });
    const opened = foldOutsideActivity({
      rows,
      turnEvents: new Map(),
      opened: new Set([...closed.lines.values()].map((line) => line.id)),
      skeleton,
    });
    const cards = opened.rows.flatMap((row) => {
      if (row.kind !== "hydrated" || row.activity?.content.kind !== "preview")
        return [];
      return row.activity.content.cards;
    });
    const expected = cards.flatMap((card) =>
      card.rows.flatMap((preview) =>
        [preview.latest, preview.failure, preview.failure?.recipient].flatMap(
          (part) =>
            part && part.row.ordinal !== null ? [part.row.ordinal] : [],
        ),
      ),
    );
    const demands = activityDemands(opened.rows);

    expect(cards).toHaveLength(17);
    expect(cards.length).toBeLessThan(EVENT_COUNT);
    expect(new Set(demands)).toEqual(new Set(expected));
    expect(demands).toHaveLength(expected.length);
    expect(demands.length).toBeLessThan(EVENT_COUNT + ANSWERED_COUNT);
  });

  it("imports every opened conversation index without widening hydration across hidden rows", () => {
    const { rows, skeleton } = makeIndex();
    const closed = foldOutsideActivity({
      rows,
      turnEvents: new Map(),
      opened: new Set(),
      skeleton,
    });
    const closedLines = [...closed.lines.values()];
    const openKeys = new Set<string>();
    for (const line of closedLines) {
      openKeys.add(line.id);
      for (const conversation of line.conversations) {
        openKeys.add(conversationId(line.id, conversation.id));
      }
    }
    const opened = foldOutsideActivity({
      rows,
      turnEvents: new Map(),
      opened: openKeys,
      skeleton,
    });
    const demands = activityDemands(opened.rows);
    const expected = skeleton.flatMap((entry, ordinal) =>
      entry.outside?.kind === "arrival" ||
      (entry.outside?.kind === "work" && entry.outside.posts?.length)
        ? [ordinal]
        : [],
    );

    expect(new Set(demands)).toEqual(new Set(expected));
    expect(demands.length).toBe(expected.length);

    const activityRows = opened.rows.filter(
      (row) =>
        row.kind === "hydrated" && row.activity?.content.kind === "preview",
    );
    expect(activityRows.length).toBe(closedLines.length);
    const firstActivity = activityRows[0];
    assert(firstActivity.kind === "hydrated");
    const content = firstActivity.activity?.content;
    assert(content?.kind === "preview");
    expect(content.cards).toHaveLength(4);
    expect(content.more).toBe(true);
    const firstLine = closedLines[0];
    expect(content.expanded.size).toBe(firstLine.conversations.length);
    const beforeScroll = visibleOrdinalRange(activityRows, 0, 1);
    const afterScroll = visibleOrdinalRange(
      activityRows,
      activityRows.length - 1,
      activityRows.length,
    );
    expect(beforeScroll).not.toBe(null);
    expect(afterScroll).not.toBe(null);
    if (beforeScroll === null || afterScroll === null) return;
    const beforeRun = beforeScroll.runs?.at(0);
    const afterRun = afterScroll.runs?.at(0);
    if (beforeRun === undefined || afterRun === undefined)
      throw new Error("Expected visible conversation demands");
    const window = completeWindow(skeleton);
    const fullOpenIndex = visibleOrdinalRange(
      activityRows,
      0,
      activityRows.length,
    );
    expect(fullOpenIndex).not.toBe(null);
    if (fullOpenIndex === null) return;
    const firstRun = fullOpenIndex.runs?.at(0);
    if (firstRun === undefined)
      throw new Error("Expected a sparse visible range");
    expect(planTranscriptHydration(window, fullOpenIndex, [])).toEqual(
      firstRun,
    );
    const beforePlan = planTranscriptHydration(window, beforeScroll, []);
    const afterPlan = planTranscriptHydration(window, afterScroll, []);
    expect(beforePlan).toEqual(beforeRun);
    expect(afterPlan).toEqual(afterRun);
  });
});

describe("an expanded Slack thread beyond the activity preview", () => {
  const messages = Array.from({ length: 400 }, (_, i) => {
    const message = priya("msg-" + String(i), DAY_ONE + i);
    return outsideRow({
      ...message,
      place: { ...message.place, thread: "shared" },
    });
  });
  const skeleton = rowSkeletonOf("chat", messages);
  function spanOf(fromOrdinal: number, to: number) {
    return {
      fromOrdinal,
      rowIds: skeleton.slice(fromOrdinal, to).map((entry) => entry.rowId),
      messages: messages.slice(fromOrdinal, to),
    };
  }
  function openThread(through: number, unavailable: number[]) {
    const spans = [spanOf(0, through), spanOf(380, 400)];
    const window: TranscriptWindow = {
      ...windowOf({
        rowCount: 400,
        spans,
        skeleton,
        skeletonComplete: true,
        invalidated: false,
      }),
      outsideView: "focused",
      unavailableRowOrdinals: unavailable,
      unavailableRowIds: unavailable.map((at) => skeleton[at].rowId),
    };
    const { rendered } = drawRun(
      spans.flatMap((s) => s.messages),
      IDLE,
      [],
      asListed,
    );
    const rows = transcriptListRows({
      window,
      rendered,
      projected: rendered,
      splitLongTurns: true,
      oldHistory: null,
    });
    const input = { rows, skeleton, focused: true, turnEvents: new Map() };
    const closed = foldOutsideActivity({ ...input, opened: new Set() });
    const target = closed.targets.get("msg-0");
    assert(target);
    const opened = foldOutsideActivity({
      ...input,
      opened: new Set([target.line, target.conversation]),
    });
    const plan = (first: number, end: number) =>
      planTranscriptHydration(
        window,
        activityOrdinalRange(opened.rows, first, end),
        [],
      );
    return { rows: opened.rows, plan };
  }

  it("fetches the visible gap at either edge and inside it after the preview scrolls away", () => {
    const { rows, plan } = openThread(160, []);
    expect(plan(140, 180)).toEqual({ fromOrdinal: 160, toOrdinal: 178 });
    expect(plan(200, 220)).toEqual({ fromOrdinal: 198, toOrdinal: 218 });
    expect(plan(370, 390)).toEqual({ fromOrdinal: 368, toOrdinal: 380 });
    expect(rows[162]).toMatchObject({
      kind: "placeholder",
      key: "msg-160",
      ordinal: 160,
    });
    expect(rows[381]).toMatchObject({
      kind: "placeholder",
      key: "msg-379",
      ordinal: 379,
    });
    const loaded = openThread(380, []);
    expect(loaded.rows.map((row) => row.key)).toEqual(
      rows.map((row) => row.key),
    );
    expect(loaded.plan(140, 390)).toBeNull();
  });

  it("keeps the failed seat and requests the next missing message without retrying an unavailable row", () => {
    const { rows, plan } = openThread(160, [160]);
    expect(rows[162]).toMatchObject({
      kind: "placeholder",
      key: "msg-160",
      unavailable: true,
    });
    expect(plan(162, 163)).toBeNull();
    expect(plan(162, 164)).toEqual({ fromOrdinal: 161, toOrdinal: 162 });
  });
});
