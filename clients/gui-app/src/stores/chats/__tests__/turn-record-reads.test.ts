import { describe, expect, it, vi } from "vitest";
import { TRANSCRIPT_RANGE_HELD_RECORDS_MAX } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  ReadTurnFrame,
  RecordRef,
  TurnFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { createTurnReducer } from "../turn-manifests";
import { createTurnReadPlanner } from "../turn-record-reads";
import { declareTurnRecords } from "../range-record-cache";
import { validateTurnRange } from "../range-answer-validation";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";
import { MAX_OUTSTANDING_HYDRATION_REQUESTS } from "../recovery-ledger";
import type { TurnReduction, TurnReadPlanner } from "../turn-records";
import { servedWhole } from "./range-record-fixtures";
import {
  bodies,
  delta,
  manifest,
  message,
  scope,
  turn,
} from "./turn-manifest-fixtures";

const a = "t/a/part";
const x = message("x", "x10");
const y = message("y", "y10");
const x11 = message("x", "x11");
const screen = new Set([a]);

function read(planner: TurnReadPlanner, state: TurnReduction): ReadTurnFrame {
  const frames = planner.plan(state, screen);
  const frame = frames[0];
  if (frames.length !== 1 || frame.kind !== "readTurn")
    throw new Error("Expected one turn read");
  return frame;
}

function reply(
  { request }: ReadTurnFrame,
  manifestFrame: TurnFrame,
  unchanged: RecordRef[],
): TurnFrame {
  return {
    ...manifestFrame,
    answer: {
      turnId: request.turnId,
      requestId: request.requestId,
      status: "ok",
      unchanged,
      unavailable: [],
    },
  };
}

describe("turn demand", () => {
  it("rechecks retained A10 outside B's opening by ID and replaces its image even at the same row and index revision", () => {
    const reducer = createTurnReducer();
    const planner = createTurnReadPlanner(scope);
    const initial = manifest(a, x);
    initial.placement.indexRevision = 7;
    initial.placement.rows.push({
      rowId: "same",
      ordinal: 4,
      hidden: false,
      context: {},
    });
    const baseline = turn([initial], x);
    const original = baseline.bodies.messages[0];
    if (original.role !== "assistant") throw new Error("Expected assistant");
    const image = {
      source: "./chart.png",
      canonicalSource: "chart.png",
      state: "resolved" as const,
      attachmentHash: "a".repeat(64),
      mediaType: "image/png" as const,
      width: null,
      height: null,
    };
    original.imageResolutions = [image];
    reducer.apply(baseline);
    reducer.apply({ kind: "reconnect" });
    const state = reducer.apply({
      kind: "snapshot",
      turns: [manifest("b", y)],
      liveTurnIds: ["b"],
      bodies: bodies(y),
    });
    expect(planner.plan(state, new Set(["b"]))).toEqual([]);
    const request = read(planner, state);
    expect(request.request).toMatchObject({
      turnId: a,
      want: "all",
      held: [x],
    });
    expect(planner.plan(state, screen)).toEqual([]);
    const frame = reply(request, turn([{ ...initial, order: [x11] }], x11), []);
    const replacement = { ...image, attachmentHash: "b".repeat(64) };
    frame.bodies.messages = [{ ...original, imageResolutions: [replacement] }];
    expect(planner.answered(frame)).toEqual([]);
    const current = reducer.apply(frame);
    expect(current.publication.published.get(a)?.get(x)).toMatchObject({
      tag: "x11",
      record: { imageResolutions: [replacement] },
    });
    expect(planner.plan(current, screen)).toEqual([]);
  });

  it("only reads the demanded unindexed group and linked dependencies before prefetch on a phone", () => {
    const reducer = createTurnReducer();
    const planner = createTurnReadPlanner(scope);
    const background = Array.from({ length: 20 }, (_, i) =>
      manifest("cold" + i, message("m" + i, "cold")),
    );
    const state = reducer.apply({
      kind: "snapshot",
      turns: [
        ...background,
        { ...manifest(a, x, y), dependsOn: ["trigger"] },
        manifest("trigger", message("u", "u1")),
      ],
      liveTurnIds: [a, ...background.map((t) => t.turnId)],
      bodies: bodies(y),
    });
    expect(planner.plan(state, new Set())).toEqual([]);
    const frames = planner.plan(state, screen);
    expect(frames).toMatchObject([
      {
        request: { turnId: a, want: [{ kind: "message", id: "x" }], held: [] },
      },
      { request: { turnId: "trigger", want: [{ kind: "message", id: "u" }] } },
    ]);
    const wider = new Set([a, ...background.map((t) => t.turnId)]);
    expect(planner.plan(state, wider)).toHaveLength(
      MAX_OUTSTANDING_HYDRATION_REQUESTS - 2,
    );
    expect(planner.plan(state, wider)).toEqual([]);
  });

  it("requests a missing record without declaring or pinning its 500 siblings", () => {
    const siblings = Array.from({ length: 500 }, (_, i) =>
      message("m" + i, "v1"),
    );
    const state = createTurnReducer().apply(
      turn([manifest(a, ...siblings, x)], ...siblings),
    );
    const planner = createTurnReadPlanner(scope);
    const frame = read(planner, state);
    expect(frame.request).toMatchObject({
      want: [{ kind: "message", id: "x" }],
      held: [],
    });
    expect(planner.pins).toEqual([]);
    expect(
      planner.answered(
        reply(frame, turn([manifest(a, ...siblings, x)], x), []),
      ),
    ).toEqual([]);
  });

  it("does not offer a superseded copy of a missing key", () => {
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest(a, x)], x));
    const planner = createTurnReadPlanner(scope);
    const frame = read(planner, reducer.apply(turn([manifest(a, x11)])));
    expect(frame.request).toMatchObject({
      want: [{ kind: "message", id: "x" }],
      held: [],
    });
    expect(
      planner.answered(reply(frame, turn([manifest(a, x)]), [x])),
    ).toBeNull();
  });

  it("admits only one known oversized replacement and frees its pins on release", () => {
    const reducer = createTurnReducer();
    const planner = createTurnReadPlanner(scope);
    const b = "t/b";
    const batch = turn([manifest(a, x), manifest(b, y)], x, y);
    for (const m of batch.bodies.messages) {
      if (m.role !== "assistant") throw new Error("Expected assistant");
      const block = m.blocks[0];
      if (block.type !== "text") throw new Error("Expected text");
      block.text = "x".repeat(TRANSCRIPT_WINDOW_MAX_BYTES);
    }
    reducer.apply(batch);
    const reconnect = reducer.apply({ kind: "reconnect" });
    const both = new Set([a, b]);
    expect(planner.plan(reconnect, both)).toMatchObject([
      { request: { turnId: a } },
    ]);
    expect(planner.plan(reconnect, both)).toEqual([]);
    const evicted = reducer.apply({ kind: "evict", turnIds: [a] });
    planner.release(evicted, [a]);
    expect(planner.pins).toHaveLength(0);
    expect(planner.plan(evicted, new Set([b]))).toMatchObject([
      { request: { turnId: b } },
    ]);
  });

  it("holds the exact all-hit base until reply, ignores a retired completion and checks again after eviction", () => {
    const reducer = createTurnReducer();
    const planner = createTurnReadPlanner(scope);
    const first = reducer.apply(turn([manifest(a, x)], x));
    const pinned = first.targets.get(a)?.get(x);
    if (!pinned) throw new Error("Expected pinned entry");
    const retained = reducer.apply({ kind: "reconnect" });
    const old = read(planner, retained);
    planner.reset();
    const current = read(planner, retained);
    const unchanged = turn([manifest(a, x)]);
    expect(planner.answered(reply(old, unchanged, [x]))).toEqual([]);
    expect(planner.pins).toHaveLength(1);
    reducer.apply({ kind: "evict", turnIds: [a] });
    const frame = reply(current, unchanged, [x]);
    const entries = planner.answered(frame);
    if (!entries) throw new Error("Expected valid pins");
    reducer.apply(frame);
    const restored = reducer.apply({ kind: "offerPinned", entries });
    expect(restored.targets.get(a)?.get(x)).toBe(pinned);
    expect(planner.pins).toEqual([]);
    const evicted = reducer.apply({ kind: "evict", turnIds: [a] });
    expect(planner.release(evicted, [a, a])).toMatchObject([
      { kind: "releaseTurn", turnId: a },
    ]);
    expect(read(planner, evicted).request).toMatchObject({
      turnId: a,
      want: "all",
      held: [],
    });
  });

  it("accepts a changed membership even if the requested member disappeared and re-demands only the newcomer", () => {
    const reducer = createTurnReducer();
    const planner = createTurnReadPlanner(scope);
    const state = reducer.apply(turn([manifest(a, x)]));
    const frame = reply(read(planner, state), turn([manifest(a, y)]), []);
    expect(planner.answered(frame)).toEqual([]);
    expect(read(planner, reducer.apply(frame)).request.want).toEqual([
      { kind: "message", id: y.id },
    ]);
  });

  it("rejects a false unchanged, an unanswered current member and a reply from another view's chat", () => {
    const state = createTurnReducer().apply(turn([manifest(a, x, y)], y));
    const planner = createTurnReadPlanner(scope);
    const missing = turn([manifest(a, x, y)]);
    expect(
      planner.answered(reply(read(planner, state), missing, [x])),
    ).toBeNull();
    expect(
      planner.answered(reply(read(planner, state), missing, [])),
    ).toBeNull();
    const actual = reply(
      read(planner, state),
      turn([manifest(a, x, y)], x),
      [],
    );
    expect(planner.answered({ ...actual, chatId: "other" })).toBeNull();
    expect(planner.plan(state, screen)).toEqual([]);
    expect(planner.answered(actual)).toEqual([]);
  });

  it("a cold answer racing revival needs one current read and no further reads through sustained text", () => {
    const reducer = createTurnReducer();
    const planner = createTurnReadPlanner(scope);
    const old = bodies(x);
    const range = servedWhole({
      requestId: "cold",
      messages: old.messages,
      events: [],
      tag: x.tag,
    });
    reducer.apply(turn([{ ...manifest(a, x), terminal: true }]));
    reducer.apply(turn([manifest(a, x11)]));
    const offer = validateTurnRange(range, null);
    if (!offer) throw new Error("Expected tagged offer");
    const revived = reducer.apply({ kind: "offer", bodies: offer.bodies });
    const request = read(planner, revived);
    expect(request.request.want).toEqual([{ kind: "message", id: "x" }]);
    let latest = x11;
    for (let i = 0; i < 50; i++) {
      const tag = "live" + i;
      const gap = reducer.apply({
        ...delta(a, latest, tag, "!"),
        change: { op: "notice" },
      });
      expect(planner.plan(gap, screen)).toEqual([]);
      latest = message("x", tag);
    }
    const answer = reply(request, turn([manifest(a, latest)], latest), []);
    expect(planner.answered(answer)).toEqual([]);
    reducer.apply(answer);
    for (let i = 0; i < 100; i++) {
      const tag = "typing" + i;
      const painted = reducer.apply(delta(a, latest, tag, "!"));
      expect(painted.publication.published.get(a)?.get(x)?.tag).toBe(tag);
      expect(planner.plan(painted, screen)).toEqual([]);
      latest = message("x", tag);
    }
  });

  it("backs off retries and stops only the unavailable tag until renewed demand or invalidation", () => {
    vi.useFakeTimers();
    try {
      const reducer = createTurnReducer();
      const planner = createTurnReadPlanner(scope);
      const state = reducer.apply(turn([manifest(a, x)]));
      const request = read(planner, state);
      const retry = reply(request, turn([]), []);
      if (!retry.answer) throw new Error("Expected answer");
      retry.answer.status = "retry";
      planner.answered(retry);
      expect(planner.retryDelayMs).toBe(100);
      expect(planner.plan(state, screen)).toEqual([]);
      vi.advanceTimersByTime(100);
      const retrying = read(planner, state);
      expect(planner.retryDelayMs).toBeNull();
      const stopped = reply(retrying, turn([manifest(a, x)]), []);
      if (!stopped.answer) throw new Error("Expected answer");
      stopped.answer.status = "unavailable";
      stopped.answer.unavailable = [{ kind: "message", id: x.id }];
      expect(planner.answered(stopped)).toEqual([]);
      const held = reducer.apply(stopped);
      expect(planner.plan(held, screen)).toEqual([]);
      planner.plan(held, new Set());
      const renewed = read(planner, held);
      stopped.answer.requestId = renewed.request.requestId;
      planner.answered(stopped);
      expect(planner.plan(held, screen)).toEqual([]);
      expect(
        read(planner, reducer.apply(turn([manifest(a, x11)]))).request.want,
      ).toEqual([{ kind: "message", id: "x" }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("tagged range offers", () => {
  it("restores omissions from the request pin after replacement, without returning range placement", () => {
    const reducer = createTurnReducer();
    const event: RecordRef = { kind: "event", id: x.id, tag: "e10" };
    const state = reducer.apply(turn([manifest(a, x, event)], x, event));
    const declaration = declareTurnRecords(state, screen);
    const later = reducer.apply(delta(a, x, "new", "!"));
    const empty = servedWhole({
      requestId: "old",
      messages: [],
      events: [],
      tag: "unused",
    });
    const range = {
      ...empty,
      omitted: [
        { ...x, index: 0 },
        { ...event, index: 0 },
      ],
    };
    const validated = validateTurnRange(range, declaration);
    expect(validated?.entries[0]).toBe(state.targets.get(a)?.get(x));
    expect(validated?.entries[1]).toBe(state.targets.get(a)?.get(event));
    expect(validated?.bodies).not.toHaveProperty("rowContext");
    expect(
      validateTurnRange(range, declareTurnRecords(later, screen)),
    ).toBeNull();
    expect(validateTurnRange(range, null)).toBeNull();
    expect(
      validateTurnRange(
        { ...range, omitted: [...range.omitted, ...range.omitted] },
        declaration,
      ),
    ).toBeNull();
    expect(
      validateTurnRange({ ...empty, recordTags: undefined }, null),
    ).toBeNull();
    expect(
      validateTurnRange({ ...empty, messages: bodies(x).messages }, null),
    ).toBeNull();
  });

  it("caps held declarations without truncating the requested set or offering overlong IDs", () => {
    const reducer = createTurnReducer();
    const refs = [
      message("a".repeat(257), "v"),
      ...Array.from({ length: 2050 }, (_, i) => message("m" + i, "v")),
    ];
    reducer.apply(turn([manifest(a, ...refs)], ...refs));
    const request = read(
      createTurnReadPlanner(scope),
      reducer.apply({ kind: "reconnect" }),
    ).request;
    expect(request.want).toBe("all");
    expect(request.held).toHaveLength(TRANSCRIPT_RANGE_HELD_RECORDS_MAX);
    expect(request.held[0].id).toBe("m0");
  });
});

describe("changes in interest and send results", () => {
  it.each(["rotate", "slide"])(
    "lets all nine visible reads finish after ten plans of latency (%s)",
    (mode) => {
      const planner = createTurnReadPlanner(scope);
      const reducer = createTurnReducer();
      const ids = Array.from(
        { length: mode === "rotate" ? 9 : 500 },
        (_, i) => "t/" + i,
      );
      const turns = ids.map((id) => manifest(id, message(id, "gap")));
      let state = reducer.apply({
        kind: "snapshot",
        turns,
        liveTurnIds: [],
        bodies: bodies(),
      });
      const open = new Map<string, { frame: ReadTurnFrame; due: number }>();
      const answered = new Set<string>();
      let releases = 0;
      // After scrolling stops the nine visible groups stay the same, but
      // layout can still change their order on every pass.
      const stop = ids.length - 9;
      for (let step = 0; step < stop + 500; step++) {
        for (const [id, { frame, due }] of open) {
          if (step < due) continue;
          const group = turns[ids.indexOf(id)];
          const answer = reply(frame, turn([group], ...group.order), []);
          expect(planner.answered(answer)).toEqual([]);
          state = reducer.apply(answer);
          open.delete(id);
          answered.add(id);
        }
        const start = Math.min(step, stop);
        const screenIds = ids.slice(start, start + 9);
        const offset = (step - start) % 9;
        const visible = new Set([
          ...screenIds.slice(offset),
          ...screenIds.slice(0, offset),
        ]);
        for (const frame of planner.plan(state, visible)) {
          if (frame.kind === "releaseTurn") {
            expect(open.delete(frame.turnId)).toBe(true);
            releases++;
          } else {
            expect(open.has(frame.request.turnId)).toBe(false);
            open.set(frame.request.turnId, { frame, due: step + 10 });
            expect(open.size).toBeLessThanOrEqual(8);
          }
        }
      }
      for (const id of ids.slice(stop)) expect(answered.has(id)).toBe(true);
      expect(open.size).toBe(0);
      expect(releases).toBe(0);
    },
  );

  it.each(["switch", "slide"])(
    "bounds actual open reads during 500 %s steps without answers",
    (mode) => {
      const planner = createTurnReadPlanner(scope);
      const ids = Array.from({ length: 500 }, (_, i) => "t/" + i);
      const base = ids.map((id) => message("base" + id, "held"));
      const state = createTurnReducer().apply({
        kind: "snapshot",
        turns: ids.map((id, i) => manifest(id, message(id, "gap"), base[i])),
        liveTurnIds: [],
        bodies: bodies(...base),
      });
      const open = new Map<string, string>();
      let requested = 0;
      let released = 0;
      function step(demand: string[]): void {
        const visible = new Set(demand.slice(0, 8));
        for (const frame of planner.plan(state, {
          all: new Set(demand),
          visible,
        })) {
          if (frame.kind === "releaseTurn") {
            expect(open.delete(frame.turnId)).toBe(true);
            released++;
          } else {
            const { turnId, requestId } = frame.request;
            expect(open.has(turnId)).toBe(false);
            open.set(turnId, requestId);
            requested++;
          }
          expect(open.size).toBeLessThanOrEqual(8);
        }
        expect(new Set(open.keys())).toEqual(new Set(ids.slice(0, 8)));
        expect(planner.pins).toHaveLength(0);
      }
      if (mode === "switch") {
        for (let i = 0; i < 500; i++)
          step(i % 2 ? [ids[8], ...ids.slice(0, 8)] : ids.slice(0, 9));
      } else {
        for (let i = 0; i < 500; i++) step(ids.slice(i, i + 8));
        for (let i = 498; i >= 0; i--) step(ids.slice(i, i + 8));
      }
      expect(requested).toBe(8);
      expect(released).toBe(0);
    },
  );

  it("finishes reads for both retained groups across a change of view", () => {
    const planner = createTurnReadPlanner(scope);
    const state = createTurnReducer().apply({
      kind: "snapshot",
      turns: [manifest(a, x), manifest("b", y)],
      liveTurnIds: [],
      bodies: bodies(),
    });
    const first = new Set([a, "b"]);
    const second = new Set([a]);
    expect(planner.plan(state, new Set([...first, ...second]))).toHaveLength(2);
    expect(planner.plan(state, second)).toEqual([]);
    expect(planner.plan(state, first)).toEqual([]);
  });

  it("renews a gap denied after it left the viewport", () => {
    const planner = createTurnReadPlanner(scope);
    const reducer = createTurnReducer();
    const group = manifest(a, x, y);
    const before = reducer.apply(turn([group], y));
    const first = read(planner, before);
    planner.plan(before, new Set());
    const late = reply(first, turn([group]), []);
    if (!late.answer) throw new Error("Expected answer");
    late.answer.status = "unavailable";
    late.answer.unavailable = [{ kind: x.kind, id: x.id }];
    expect(planner.answered(late)).toEqual([]);
    const next = read(planner, reducer.apply(late));
    expect(next.request.requestId).not.toBe(first.request.requestId);
    expect(next.request.want).toEqual([{ kind: x.kind, id: x.id }]);
  });

  it.each([false, true])(
    "gives the next available slot to visible work, retaining prefetch %s",
    (keepCold) => {
      const planner = createTurnReadPlanner(scope);
      const reducer = createTurnReducer();
      const held = Array.from(
        { length: MAX_OUTSTANDING_HYDRATION_REQUESTS },
        (_, i) => message("held" + i, "base"),
      );
      const cold = held.map((ref, i) =>
        manifest("cold" + i, ref, message("missing" + i, "gap")),
      );
      const ids = cold.map((t) => t.turnId);
      reducer.apply(turn(cold, ...cold.flatMap((t) => t.order)));
      reducer.apply({ kind: "reconnect" });
      const state = reducer.apply({
        kind: "snapshot",
        turns: [manifest(a, x)],
        liveTurnIds: [a],
        bodies: bodies(),
      });
      const first = planner.plan(state, new Set(ids));
      expect(first).toHaveLength(ids.length);
      expect(planner.pins).toHaveLength(ids.length);
      const demand = {
        all: new Set([...(keepCold ? ids : []), a]),
        visible: screen,
      };
      expect(planner.plan(state, demand)).toEqual([]);
      const oldest = first[0];
      if (oldest.kind !== "readTurn") throw new Error("Expected read");
      planner.answered(reply(oldest, turn([cold[0]], ...cold[0].order), []));
      expect(planner.plan(state, demand)).toMatchObject([
        { kind: "readTurn", request: { turnId: a } },
      ]);
      expect(planner.pins).toHaveLength(ids.length - 1);
      expect(planner.plan(state, demand)).toEqual([]);
      expect(planner.retryDelayMs).toBeNull();
    },
  );

  it("a refused send drops its pin immediately, and cannot cancel the next request", () => {
    const planner = createTurnReadPlanner(scope);
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest(a, x, y)], x, y));
    const state = reducer.apply({ kind: "reconnect" });
    const first = read(planner, state);
    planner.sendFailed(first);
    expect(planner.pins).toHaveLength(0);
    expect(planner.retryDelayMs).toBeNull();
    const retry = read(planner, state);
    expect(retry.request.requestId).not.toBe(first.request.requestId);
    planner.sendFailed(first);
    expect(planner.plan(state, screen)).toEqual([]);
    expect(planner.pins).toHaveLength(1);
    planner.reset();
    expect(planner.pins).toEqual([]);
  });

  it("retries a refused release before replacing its read and ignores a late denial", () => {
    const planner = createTurnReadPlanner(scope);
    const group = manifest(a, x, y);
    const reducer = createTurnReducer();
    reducer.apply(turn([group], x, y));
    const state = reducer.apply({ kind: "reconnect" });
    const old = read(planner, state);
    const evicted = reducer.apply({ kind: "evict", turnIds: [a] });
    const batch = planner.plan(evicted, new Set(["other"]));
    expect(batch).toMatchObject([
      { kind: "releaseTurn", turnId: a },
      { kind: "readTurn", request: { turnId: "other" } },
    ]);
    for (const frame of batch) planner.sendFailed(frame);
    expect(planner.pins).toHaveLength(1);
    const retried = planner.plan(evicted, screen);
    expect(retried).toMatchObject([
      { kind: "releaseTurn", turnId: a },
      { kind: "readTurn", request: { turnId: a } },
    ]);
    const late = reply(old, turn([group]), []);
    if (!late.answer) throw new Error("Expected answer");
    late.answer.status = "unavailable";
    late.answer.unavailable = [x];
    expect(planner.answered(late)).toEqual([]);
    expect(planner.pins).toHaveLength(0);
    expect(planner.plan(state, screen)).toEqual([]);
    const current = retried[1];
    if (current.kind !== "readTurn") throw new Error("Expected read");
    expect(planner.answered(reply(current, turn([group], x, y), []))).toEqual(
      [],
    );
    expect(planner.pins).toHaveLength(0);
  });

  it("retries unsent evictions, drops answered pins and clears all releases on close", () => {
    const planner = createTurnReadPlanner(scope);
    const group = manifest(a, x, y);
    const reducer = createTurnReducer();
    reducer.apply(turn([group], x, y));
    const state = reducer.apply({ kind: "reconnect" });
    const old = read(planner, state);
    const removed = reducer.apply({ kind: "evict", turnIds: [a] });
    const evictions = planner.release(removed, [a, "other"]);
    for (const frame of evictions) planner.sendFailed(frame);
    expect(planner.pins).toHaveLength(1);
    expect(planner.answered(reply(old, turn([group], x, y), []))).toEqual([]);
    expect(planner.pins).toHaveLength(0);
    const retried = planner.plan(removed, new Set());
    expect(retried).toEqual(evictions);
    for (const frame of retried) planner.sendFailed(frame);
    planner.reset();
    expect(planner.plan(state, new Set())).toEqual([]);
  });
});

it("withdraws a refused eviction when an owner is held again before retry", () => {
  const planner = createTurnReadPlanner(scope);
  const reducer = createTurnReducer();
  const group = manifest(a, x, y);
  reducer.apply(turn([group], x, y));
  const before = reducer.apply({ kind: "reconnect" });
  const first = read(planner, before);
  const gone = reducer.apply({ kind: "evict", turnIds: [a] });
  const [release] = planner.release(gone, [a]);
  planner.sendFailed(release);
  const back = reducer.apply(turn([group], y));
  expect(planner.plan(back, screen)).toEqual([]);
  expect(planner.pins).toHaveLength(1);
  expect(planner.answered(reply(first, turn([group], x, y), []))).toEqual([]);
  expect(planner.pins).toHaveLength(0);
});
