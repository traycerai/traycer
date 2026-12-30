import { expect, it } from "vitest";
import type {
  TurnFrame,
  RecordFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { createTurnSession } from "../turn-session";
import {
  emptyTranscriptWindow,
  evictTranscriptWindowToBudget,
  hydratedRecords,
  transcriptHydrationGaps,
} from "../transcript-window";
import {
  scope,
  manifest,
  message,
  bodies,
  delta,
  turn,
} from "./turn-manifest-fixtures";

const x = message("x", "old");
const visible = { fromOrdinal: 0, toOrdinal: 1 };

function open(count: number) {
  const session = createTurnSession(scope, () => true);
  const refs = [
    x,
    ...Array.from({ length: count }, (_, i) => message(String(i), "old")),
  ];
  const turns = refs.map((ref, ordinal) => {
    const owner = manifest("t/" + ref.id, ref);
    owner.placement.rows.push({
      rowId: "assistant:" + ref.id,
      ordinal,
      hidden: false,
      context: {},
    });
    return owner;
  });
  const window = session.snapshot(
    { ...emptyTranscriptWindow(), rowCount: refs.length, epoch: 1 },
    {
      turns,
      liveTurnIds: ["t/x"],
      tail: { ...bodies(...refs), fromOrdinal: 0 },
    },
  );
  function apply(before: typeof window, frame: TurnFrame | RecordFrame) {
    const next = session.frame(before, frame);
    if (!next) throw new Error("Rejected frame");
    return next;
  }
  return { session, window, turns, apply };
}

it("retains no owner or target for ten thousand empty or removed groups", () => {
  const { session, window, apply } = open(0);
  let next = window;
  for (let i = 0; i < 10000; i += 100) {
    const empty = Array.from({ length: 100 }, (_, j) =>
      manifest("e/" + (i + j)),
    );
    empty[0].state = "present";
    empty[1].state = "hidden";
    next = apply(next, turn(empty));
  }
  next = session.evicted(
    evictTranscriptWindowToBudget(next, 1000000, visible, []),
  );
  expect(next.turns?.targets?.size).toBe(1);
  expect(next.turns?.published.size).toBe(1);
  expect(next.hydratedBytes).toBe(window.hydratedBytes);
});

it("keeps a listed hidden slot so it does not draw as a hole", () => {
  const { window, apply } = open(0);
  const hidden = manifest("t/x");
  hidden.state = "hidden";
  hidden.placement.rows.push({
    rowId: "assistant:x",
    ordinal: 0,
    hidden: true,
    context: {},
  });
  const next = apply(window, turn([hidden]));
  expect(next.turnLayout?.rows).toMatchObject([{ hidden: true, ordinal: 0 }]);
  expect(next.records.messages.size).toBe(0);
});

it("a late manifest cannot undo removal, even after a change of epoch", () => {
  const { session, window, turns, apply } = open(0);
  const gone = manifest("t/x");
  gone.placement.indexRevision++;
  let current = apply(window, turn([gone]));
  current = apply(current, turn(turns, x));
  expect(current.records.messages.has("x")).toBe(false);
  const moved = manifest("t/x");
  moved.placement = { epoch: 2, indexRevision: 0, rows: [] };
  current = apply(current, turn([moved]));
  turns[0].placement.indexRevision = 99;
  current = apply(current, turn(turns, x));
  expect(current.records.messages.has("x")).toBe(false);
  const frozen = session.disconnect(current) ?? current;
  const fresh = session.snapshot(frozen, {
    turns,
    liveTurnIds: [],
    tail: { ...bodies(x), fromOrdinal: 0 },
  });
  expect(fresh.records.messages.has("x")).toBe(true);
});

it("one hundred words never copy the other turns or their rows", () => {
  const { window, apply } = open(1000);
  let current = window;
  let last = x;
  let walked = 0;
  const iterate = Map.prototype[Symbol.iterator];
  const slice = Array.prototype.slice;
  try {
    Map.prototype[Symbol.iterator] = function () {
      if (this.size >= 1000) walked += this.size;
      return iterate.call(this);
    };
    Array.prototype.slice = function (...args): unknown[] {
      if (this.length >= 1000) walked += this.length;
      return slice.apply(this, args);
    };
    for (let i = 0; i < 100; i++) {
      const tag = "v" + i;
      current = apply(current, delta("t/x", last, tag, "z"));
      last = message("x", tag);
    }
  } finally {
    Map.prototype[Symbol.iterator] = iterate;
    Array.prototype.slice = slice;
  }
  expect(walked).toBe(0);
  expect(current.turnLayout?.rows).toBe(window.turnLayout?.rows);
  expect(window.records.messages.get("x")?.tag).toBe("old");
  expect(current.records.messages.get("x")?.tag).toBe("v99");
  const after = hydratedRecords(current).messages;
  expect(after[0]).toBe(current.records.messages.get("x")?.record);
  expect(after.slice(1)).toEqual(hydratedRecords(window).messages.slice(1));
});

it("scrolls through loaded turns without visiting their placements", () => {
  const { session, window, turns } = open(590);
  let visited = 0;
  for (const { placement } of turns) {
    const rows = placement.rows;
    Object.defineProperty(placement, "rows", {
      get() {
        visited++;
        return rows;
      },
    });
  }
  for (let fromOrdinal = 430; fromOrdinal < 450; fromOrdinal++) {
    const screen = { fromOrdinal, toOrdinal: fromOrdinal + 10 };
    session.plan(window, screen, null, [10, 20, 30]);
  }
  expect(visited).toBe(0);
});

it("checks a held ordinal without copying or scanning all hydrated spans", () => {
  const { window } = open(590);
  let visited = 0;
  const spans = new Proxy(window.spans, {
    get(target, key, receiver): unknown {
      if (typeof key === "string" && key !== "length") visited++;
      return Reflect.get(target, key, receiver);
    },
  });
  expect(
    transcriptHydrationGaps(
      { ...window, spans },
      { fromOrdinal: 439, toOrdinal: 440 },
    ),
  ).toEqual([]);
  expect(visited).toBeLessThan(20);
});
