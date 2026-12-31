import { expect, it } from "vitest";
import type {
  ReadTurnFrame,
  ReleaseTurnFrame,
  TurnFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { createTurnSession } from "../turn-session";
import { publishedRowGaps, transcriptListRows } from "../transcript-list-rows";
import { servedWhole } from "./range-record-fixtures";
import { model, skeletonEntry } from "./transcript-list-rows-fixtures";
import {
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  evictTranscriptWindowToBudget,
} from "../transcript-window";
import {
  scope,
  message,
  manifest,
  bodies,
  turn,
} from "./turn-manifest-fixtures";

const x = message("x", "old"),
  y = message("y", "old");
const visible = { fromOrdinal: 0, toOrdinal: 1 };

function open() {
  const requests: ReadTurnFrame[] = [];
  const releases: ReleaseTurnFrame[] = [];
  const link = { fail: false };
  const adapter = createTurnSession(scope, (frame) => {
    if (link.fail) throw new Error("closed");
    if (frame.kind === "releaseTurn") releases.push(frame);
    else requests.push(frame);
    return true;
  });
  const targets = [x, y].map((ref, ordinal) => {
    const t = manifest("t/" + ref.id, ref);
    t.placement.rows.push({
      ordinal,
      rowId: "assistant:" + ref.id,
      context: {},
      hidden: false,
    });
    return t;
  });
  let window = adapter.snapshot(
    { ...emptyTranscriptWindow(), rowCount: 3, epoch: 1 },
    { turns: targets, liveTurnIds: [], tail: { ...bodies(), fromOrdinal: 3 } },
  );
  return {
    link,
    requests,
    releases,
    adapter,
    plan() {
      adapter.plan(window, visible, null, []);
    },
    all() {
      adapter.plan(window, visible, null, [1]);
    },
    reply(frame: TurnFrame) {
      const next = adapter.frame(window, frame);
      if (!next) throw new Error("Invalid reply");
      window = next;
    },
    evict() {
      window = adapter.evicted(
        evictTranscriptWindowToBudget(
          window,
          0,
          { fromOrdinal: 2, toOrdinal: 3 },
          [],
        ),
      );
    },
    reopen() {
      window = adapter.disconnect(window) ?? window;
      window = adapter.snapshot(window, {
        turns: targets,
        liveTurnIds: [],
        tail: { ...bodies(), fromOrdinal: 3 },
      });
    },
    get window() {
      return window;
    },
    denied() {
      const { request } = requests[0];
      return {
        ...turn([targets[0]]),
        answer: {
          requestId: request.requestId,
          turnId: request.turnId,
          status: "unavailable" as const,
          unchanged: [],
          unavailable: [{ kind: x.kind, id: x.id }],
        },
      };
    },
  };
}

it("requests the missing visible replacement before checking a frozen row", () => {
  const h = open();
  const previous = message("x", "previous");
  const before = manifest("t/x", previous);
  before.placement.rows.push({
    ordinal: 0,
    rowId: "assistant:x",
    context: {},
    hidden: false,
  });
  h.reply(turn([before], previous));
  h.reopen();
  h.adapter.plan(h.window, { fromOrdinal: 0, toOrdinal: 2 }, null, []);
  expect(h.requests.map((f) => f.request.turnId)).toEqual(["t/y", "t/x"]);
});

it("drops the failed read and every unsent sibling when a batch throws", () => {
  const h = open();
  h.link.fail = true;
  expect(() => h.all()).toThrow("closed");
  h.link.fail = false;
  h.all();
  expect(h.requests.map((f) => f.request.turnId)).toEqual(["t/x", "t/y"]);
});

it("forwards empty demand on rest so the same denied turn can be requested again", () => {
  const h = open();
  h.plan();
  h.reply(h.denied());
  h.plan();
  expect(h.requests).toHaveLength(1);
  h.adapter.rest();
  h.plan();
  expect(h.requests).toHaveLength(2);
});

it("resets unanswered requests on a new subscription even when the tags match", () => {
  const h = open();
  h.plan();
  h.reopen();
  h.plan();
  expect(h.requests).toHaveLength(2);
});

it("retires a stale cold answer before requesting the exact body again", () => {
  const h = open();
  h.plan();
  const answer = h.denied().answer;
  h.reply({
    ...turn([left(x)], message("x", "stale")),
    answer: { ...answer, status: "ok", unavailable: [] },
  });
  h.plan();
  expect(h.requests).toHaveLength(2);
  expect(h.window.records.messages.has("x")).toBe(false);
});

it("releases a staged eviction even if its owner is demanded again immediately", () => {
  const h = open();
  h.reply(turn([left(x, message("other", "needed"))], x));
  h.plan();
  expect(h.requests[0].request.held).toEqual([]);
  expect(h.adapter.pins).toHaveLength(0);
  h.evict();
  expect(h.releases.map((f) => f.turnId)).toContain("t/x");
  expect(h.adapter.pins).toHaveLength(0);
  h.reply(turn([left(x)]));
  h.plan();
  expect(h.requests).toHaveLength(2);
  expect(h.requests[1].request.held).toEqual([]);
});

it("charges and evicts a late complete answer again after the first eviction", () => {
  const h = open();
  h.reply(turn([left(x, message("other", "needed"))], x));
  h.plan();
  h.evict();
  h.reply({
    ...turn([left(x)], x),
    answer: { ...h.denied().answer, status: "ok", unavailable: [] },
  });
  h.evict();
  expect(h.window.turns?.published.has("t/x")).toBe(false);
  expect(h.releases.map((f) => f.turnId).filter((id) => id === "t/x")).toEqual([
    "t/x",
    "t/x",
  ]);
});

function left(...order: TurnFrame["turns"][number]["order"]) {
  const t = manifest("t/x", ...order);
  t.placement.rows.push({
    ordinal: 0,
    rowId: "assistant:x",
    context: {},
    hidden: false,
  });
  return t;
}

function busyWindow() {
  const sent: (ReadTurnFrame | ReleaseTurnFrame)[] = [];
  const link = { writable: true };
  const adapter = createTurnSession(scope, (frame) => {
    if (!link.writable) return false;
    sent.push(frame);
    return true;
  });
  const turns = Array.from({ length: 9 }, (_, ordinal) => {
    const id = String(ordinal);
    const t = manifest("t/" + id, message(id, "a"));
    t.placement.rows.push({
      rowId: "assistant:" + id,
      ordinal,
      hidden: false,
      context: {},
    });
    return t;
  });
  const window = adapter.snapshot(
    { ...emptyTranscriptWindow(), rowCount: 9, epoch: 1 },
    { turns, liveTurnIds: [], tail: { ...bodies(), fromOrdinal: 9 } },
  );
  return {
    sent,
    link,
    plan(fromOrdinal: number) {
      adapter.plan(window, { fromOrdinal, toOrdinal: 9 }, null, [0]);
    },
  };
}
it("keeps at most eight reads open and never resends an open request", () => {
  const h = busyWindow();
  h.plan(0);
  h.plan(0);
  expect(h.sent).toHaveLength(8);
  expect(
    new Set(h.sent.map((f) => f.kind === "readTurn" && f.request.turnId)).size,
  ).toBe(8);
});

it("keeps the margin owner and seven visible reads while the ninth waits for credit", () => {
  const h = busyWindow();
  h.plan(0);
  h.link.writable = false;
  h.plan(1);
  expect(h.sent).toHaveLength(8);
  h.link.writable = true;
  h.plan(1);
  h.plan(1);
  expect(h.sent).toHaveLength(8);
});

it("keeps a preview assistant visible without declaring its cached copy to either reader", () => {
  const frames: (ReadTurnFrame | ReleaseTurnFrame)[] = [];
  const adapter = createTurnSession(scope, (frame) => {
    frames.push(frame);
    return true;
  });
  const preview = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: 1,
      indexRevision: 4,
      rowCount: 11,
      tail: { ...bodies(x), fromOrdinal: 10, rowIds: ["assistant:x"] },
    },
    null,
    null,
  );
  const rebuilding = applyWindowedSnapshot(
    adapter.opening(preview),
    {
      epoch: 1,
      indexRevision: null,
      recordGeneration: 1,
      recordIndexRevision: 4,
      rowCount: 11,
      tail: { messages: [], events: [], fromOrdinal: 11 },
    },
    null,
    null,
  );
  const window = adapter.snapshot(rebuilding, {
    turns: [],
    liveTurnIds: [],
    tail: { ...bodies(), fromOrdinal: 11 },
  });
  expect(window.turns?.frozen.has("t/x")).toBe(true);
  const screen = { fromOrdinal: 10, toOrdinal: 11 };
  expect(adapter.declare(window, { fromOrdinal: 0, toOrdinal: 11 })).toBeNull();
  adapter.plan(window, screen, null, []);
  expect(frames).toMatchObject([
    { kind: "readTurn", request: { turnId: "t/x", held: [] } },
  ]);
});

it("pairs an unavailable turn row with its ordinal only until its body arrives", () => {
  const h = open();
  h.plan();
  h.reply(h.denied());
  expect(h.window.unavailableRowIds).toEqual(["assistant:x"]);
  expect(h.window.unavailableRowOrdinals).toEqual([0]);
  h.reply(turn([left(x)], x));
  expect(h.window.unavailableRowIds).toEqual([]);
  expect(h.window.unavailableRowOrdinals).toEqual([]);
});

it("does not let an answer for a retired request mark a new read unavailable", () => {
  const h = open();
  h.plan();
  const old = h.denied();
  h.reopen();
  h.plan();
  h.reply(old);
  expect(h.window.unavailableRowIds).toEqual([]);
});

it("marks only missing rows of a partial range and clears the pair on publication", () => {
  const h = open();
  h.reply(turn([left(x)], x));
  const rowIds = ["assistant:x", "assistant:y"];
  const range = {
    ...servedWhole({ requestId: "r", messages: [], events: [], tag: "old" }),
    rowIds,
    incompleteRowIds: rowIds,
  };
  const result = h.adapter.range(h.window, range, null)?.window;
  expect(result?.unavailableRowIds).toEqual(["assistant:y"]);
  expect(result?.unavailableRowOrdinals).toEqual([1]);
  if (!result) throw new Error("Missing window");
  const next = h.adapter.range(
    result,
    {
      ...range,
      ...bodies(y),
      incompleteRowIds: [],
    },
    null,
  )?.window;
  expect(next?.unavailableRowIds).toEqual([]);
  expect(next?.unavailableRowOrdinals).toEqual([]);
});

it("releases a read whose unpainted target has lost every indexed row", () => {
  const h = open();
  h.plan();
  const next = h.adapter.indexed({
    ...h.window,
    rowCount: 0,
    indexRevision: 5,
    skeletonComplete: true,
  });
  expect(next.turns?.targets?.size).toBe(0);
  expect(next.turns?.frozen.size).toBe(0);
  expect(h.releases.map((r) => r.turnId)).toContain("t/x");
});

it("never releases a held turn when a range beats its read, even when demand moves", () => {
  const h = open();
  h.plan();
  const range = {
    ...servedWhole({
      requestId: "r",
      messages: bodies(x).messages,
      events: [],
      tag: x.tag,
    }),
    rowIds: ["assistant:x"],
  };
  const next = h.adapter.range(h.window, range, null)?.window;
  if (!next) throw new Error("Missing range");
  expect(next.turns?.published.has("t/x")).toBe(true);
  h.adapter.plan(next, visible, null, []);
  h.adapter.rest();
  h.adapter.plan(next, visible, null, []);
  expect(h.releases).toEqual([]);
  expect(h.requests).toHaveLength(1);

  h.adapter.plan(next, { fromOrdinal: 1, toOrdinal: 2 }, null, []);
  expect(h.releases).toEqual([]);
  expect(h.requests.map(({ request }) => request.turnId)).toEqual([
    "t/x",
    "t/y",
  ]);
});

it("keeps the screen ahead of the page the list is reading towards", () => {
  const h = open();
  const page = { fromOrdinal: 1, toOrdinal: 2, readAheadFrom: 0 };
  h.adapter.plan(h.window, page, null, []);
  h.adapter.plan(h.window, page, null, []);
  expect(h.requests.map(({ request }) => request.turnId)).toEqual([
    "t/y",
    "t/x",
  ]);
});

it.each([
  ["finished", true],
  ["running", false],
])(
  "shows no loading row for a %s turn the next snapshot omits",
  (_, terminal) => {
    const adapter = createTurnSession(scope, () => true);
    const owner = { ...left(x), terminal };
    const first = adapter.snapshot(
      {
        ...emptyTranscriptWindow(),
        rowCount: 1,
        epoch: 1,
        indexRevision: 4,
        skeleton: [skeletonEntry("assistant:x")],
        skeletonComplete: true,
      },
      {
        turns: [owner],
        liveTurnIds: [owner.turnId],
        tail: { ...bodies(x), fromOrdinal: 0 },
      },
    );
    const window = adapter.snapshot(first, {
      turns: [],
      liveTurnIds: [],
      tail: { ...bodies(), fromOrdinal: 1 },
    });
    const rows = transcriptListRows({
      window,
      rendered: [...window.records.messages.keys()].map((id) =>
        model("assistant:" + id),
      ),
      gaps: publishedRowGaps(window, publishedRowGaps(first, null)),
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(rows.map((row) => [row.kind, row.key])).toEqual([
      ["hydrated", "assistant:x"],
    ]);
  },
);
