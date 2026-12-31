import { describe, expect, it } from "vitest";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import type {
  RecordRef,
  TurnManifest,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { createTurnReducer } from "../turn-manifests";
import type { TurnInput, TurnReduction } from "../turn-records";
import { turnMessage } from "./range-record-fixtures";
import {
  bodies,
  delta,
  manifest,
  message,
  turn,
} from "./turn-manifest-fixtures";

const x = message("x", "x10");
const y = message("y", "y10");
const x11 = message("x", "x11");
const y11 = message("y", "y11");
const event: RecordRef = { kind: "event", id: "x", tag: "event1" };

function drawn({ publication }: TurnReduction) {
  return [...publication.published].flatMap(([owner, t]) =>
    [...t.entries()].map((e) => [owner, e.tag]),
  );
}

describe("ordered turn publication", () => {
  it("stages Y while X is missing, applies later edits there and replaces the whole picture once", () => {
    const reducer = createTurnReducer();
    const first = reducer.apply(turn([manifest("a", x, y)], x, y));
    const partial = reducer.apply(turn([manifest("a", y11, x11)], y11));
    expect(partial.targets.get("a")?.missing).toEqual([x11]);
    const edited = reducer.apply(delta("a", y11, "y12", "!"));
    expect(edited.publication.stagedChange?.before?.tag).toBe("y11");
    expect(edited.publication.stagedChange?.after?.tag).toBe("y12");
    const old = reducer.apply({ kind: "offer", bodies: bodies(x, y11) });
    for (const state of [partial, edited, old]) {
      expect(state.publication.published.get("a")).toBe(
        first.publication.published.get("a"),
      );
      expect(state.publication.frozen.has("a")).toBe(true);
    }
    const complete = reducer.apply({ kind: "offer", bodies: bodies(x11) });
    expect(drawn(complete)).toEqual([
      ["a", "y12"],
      ["a", "x11"],
    ]);
    expect(
      complete.publication.published.get("a")?.get(y)?.record,
    ).toMatchObject({ blocks: [{ text: "y11!" }] });
    expect([...complete.publication.staged]).toEqual([]);
    expect([...edited.publication.staged]).toEqual(
      [...old.publication.staged].filter((e) => e.tag === "y12"),
    );
    expect(drawn(first)).toEqual([
      ["a", "x10"],
      ["a", "y10"],
    ]);
  });

  it("carries a dependency through two moves, including empty owners and a decorating event of the same ID", () => {
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest("a", x, y, event)], x, y, event));
    const moved = reducer.apply(
      turn([manifest("b", y), manifest("a", x11, event)]),
    );
    const movedAgain = reducer.apply(turn([manifest("b"), manifest("c", y)]));
    for (const state of [moved, movedAgain])
      expect(drawn(state)).toEqual([
        ["a", "x10"],
        ["a", "y10"],
        ["a", "event1"],
      ]);
    expect(movedAgain.publication.linked.get("c")).toEqual(
      new Set(["a", "b", "c"]),
    );
    const done = reducer.apply({ kind: "offer", bodies: bodies(x11) });
    expect(drawn(done).sort()).toEqual([
      ["a", "event1"],
      ["a", "x11"],
      ["c", "y10"],
    ]);
    expect(done.publication.published.has("b")).toBe(false);
    expect(done.targets.has("b")).toBe(false);
    expect(done.publication.frozen.size).toBe(0);
  });

  it("a late live offer cannot undo the host's rollback after a failed flush", () => {
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest("a", x)], x));
    const live = reducer.apply(delta("a", x, "x11", "!"));
    const rollback = reducer.apply(turn([manifest("a", x)], x));
    const late = reducer.apply({
      kind: "offerPinned",
      entries: [...(live.publication.published.get("a")?.entries() ?? [])],
    });
    expect(drawn(late)).toEqual([["a", "x10"]]);
    expect(late.publication.published.get("a")).toBe(
      rollback.publication.published.get("a"),
    );
    const named = reducer.apply(turn([manifest("a", x11)]));
    expect(drawn(named)).toEqual([["a", "x11"]]);
  });

  it("retags immutable bytes, advances a notice without them, and never deltas a missing base", () => {
    const reducer = createTurnReducer();
    const first = reducer.apply(turn([manifest("a", x)], x));
    const flushed = reducer.apply({
      ...delta("a", x, "x11", ""),
      change: { op: "retag" },
    });
    const before = first.publication.published.get("a")?.get(x);
    const after = flushed.publication.published.get("a")?.get(x);
    expect(after?.record).toBe(before?.record);
    expect(before?.tag).toBe("x10");
    expect(flushed.publication.changed).toEqual({ turnId: "a", ref: x11 });
    const notice = reducer.apply({
      ...delta("a", x11, "x12", ""),
      change: { op: "notice" },
    });
    expect(notice.targets.get("a")?.missing).toEqual([message("x", "x12")]);
    const missing = reducer.apply(delta("a", message("x", "x12"), "x13", "!"));
    expect(missing.targets.get("a")?.missing).toEqual([message("x", "x13")]);
    expect(drawn(missing)).toEqual([["a", "x11"]]);
    const whole = reducer.apply({
      ...delta("a", message("x", "x13"), "x14", ""),
      change: {
        op: "whole",
        body: { kind: "message", value: turnMessage("x", "recovered") },
      },
    });
    expect(drawn(whole)).toEqual([["a", "x14"]]);
    expect(whole.publication.changed).toBeUndefined();
  });

  it("rejects even matching siblings after an unexpected predecessor until the next manifest", () => {
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest("a", x, y)], x, y));
    reducer.apply(delta("a", x11, "x12", "!"));
    const late = reducer.apply(delta("a", y, "y11", "?"));
    expect(late.check.has("a")).toBe(true);
    expect(drawn(late)).toEqual([
      ["a", "x10"],
      ["a", "y10"],
    ]);
    const recovered = reducer.apply(turn([manifest("a", x11, y11)], x11, y11));
    expect(drawn(recovered)).toEqual([
      ["a", "x11"],
      ["a", "y11"],
    ]);
    expect(
      reducer.apply(delta("unknown", x, "x11", "!")).check.has("unknown"),
    ).toBe(true);
  });

  it("keeps off-tail proof and offers across an auxiliary snapshot on the same FIFO", () => {
    const reducer = createTurnReducer();
    const original = reducer.apply(turn([manifest("a", x)], x));
    reducer.apply({ kind: "offer", bodies: bodies(y) });
    const aux = {
      kind: "snapshot" as const,
      turns: [manifest("b", y)],
      liveTurnIds: [],
      bodies: bodies(),
    };
    const refreshed = reducer.apply(aux);
    expect(refreshed.targets.get("a")).toBe(original.targets.get("a"));
    expect(refreshed.publication.frozen.size).toBe(0);
    expect(drawn(refreshed)).toEqual([
      ["a", "x10"],
      ["b", "y10"],
    ]);
    expect(drawn(reducer.apply(delta("a", x, "x11", "!")))).toEqual([
      ["a", "x11"],
      ["b", "y10"],
    ]);
  });

  it("does not wait on a never-published empty group after a second reconnect", () => {
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest("a", x)], x));
    reducer.apply({ kind: "reconnect" });
    reducer.apply(turn([manifest("a", x11), manifest("empty")]));
    reducer.apply({ kind: "reconnect" });
    const reopened = reducer.apply({
      kind: "snapshot",
      turns: [manifest("a", x11)],
      liveTurnIds: [],
      bodies: bodies(x11),
    });
    expect(drawn(reopened)).toEqual([["a", "x11"]]);
    expect(reopened.publication.linked.size).toBe(0);
  });

  it.each(["record", "row"])(
    "binds a reconnected owner to the off-tail predecessor by %s",
    (kind) => {
      const reducer = createTurnReducer();
      const a = manifest("a", x);
      const b = manifest("b", kind === "record" ? x : y);
      const data = bodies(...b.order);
      if (kind === "row")
        for (const t of [a, b])
          t.placement.rows.push({
            rowId: "moved",
            ordinal: null,
            hidden: false,
            context: {},
          });
      reducer.apply(turn([a], x));
      reducer.apply({ kind: "reconnect" });
      const pending = reducer.apply({
        kind: "snapshot",
        turns: [b],
        liveTurnIds: ["b"],
        bodies: data,
      });
      expect(drawn(pending)).toEqual([["a", "x10"]]);
      expect(pending.check.has("a")).toBe(true);
      expect(drawn(reducer.apply(turn([manifest("a")])))).toEqual([
        ["b", b.order[0].tag],
      ]);
    },
  );

  it("keeps a stopped turn with its trigger without waiting for unrelated live bodies", () => {
    const reducer = createTurnReducer();
    const state = reducer.apply({
      kind: "snapshot",
      turns: [
        { ...manifest("a", x), dependsOn: ["m/z"] },
        manifest("m/z", event),
        manifest("cold", y),
      ],
      liveTurnIds: ["cold"],
      bodies: bodies(x),
    });
    expect(drawn(state)).toEqual([]);
    expect(
      drawn(reducer.apply({ kind: "offer", bodies: bodies(event) })),
    ).toEqual([
      ["a", "x10"],
      ["m/z", "event1"],
    ]);
  });

  it("preserves the envelope, block type, byte charge and untouched identities without walking the order", () => {
    const reducer = createTurnReducer();
    const refs = Array.from({ length: 2000 }, (_, n) =>
      message("m" + n, "t" + n),
    );
    const frame = turn([manifest("a", ...refs, x)], ...refs, x);
    const record = frame.bodies.messages.at(-1);
    if (record?.role !== "assistant") throw new Error("Expected assistant");
    record.blocksVersion = 9;
    record.blocks.unshift({
      type: "reasoning",
      blockId: "x-text",
      timestamp: 1,
      status: "completed",
      content: "untouched",
      startedAt: 1,
    });
    const first = reducer.apply(frame);
    const original = first.publication.published.get("a");
    if (!original) throw new Error("Missing published original");
    Object.defineProperty(original.manifest, "order", {
      get() {
        throw new Error("walked turn");
      },
    });
    let prev = x;
    for (const [i, part] of ['"\\\n', "\ud83d", "\ude80"].entries()) {
      const state = reducer.apply(delta("a", prev, "live" + i, part));
      const current = state.publication.published.get("a");
      if (!current) throw new Error("Missing published current");
      expect(current.get(refs[0])).toBe(original.get(refs[0]));
      const entry = current.get(x);
      if (!entry) throw new Error("Missing published entry");
      expect(entry.bytes).toBe(recordByteLength(entry.record));
      expect(entry.record).toMatchObject({
        timestamp: 100,
        blocksVersion: 10 + i,
        blocks: [{ type: "reasoning", content: "untouched" }, { type: "text" }],
      });
      prev = message("x", entry.tag);
    }
  });
});

describe("retained owners and charges", () => {
  it.each(["whole", "staged delta"])(
    "publishes a %s even if another frozen turn uses the same block ID",
    (mode) => {
      const reducer = createTurnReducer();
      const z = message("z", "z10");
      const waiting = mode === "staged delta";
      reducer.apply(turn([manifest("a", x)], x));
      reducer.apply({ kind: "reconnect" });
      reducer.apply({
        kind: "snapshot",
        turns: [manifest("b", y, ...(waiting ? [z] : []))],
        liveTurnIds: ["b"],
        bodies: bodies(y),
      });
      const frame = delta("b", y, y11.tag, "x10");
      if (waiting) {
        frame.change = {
          op: "delta",
          event: {
            type: "text.delta",
            blockId: "x-text",
            timestamp: 5,
            delta: "x10",
          },
        };
      } else {
        const value = turnMessage("y", "y10");
        const old = turnMessage("x", "x10");
        if (value.role !== "assistant" || old.role !== "assistant")
          throw new Error("Expected assistants");
        value.blocks.push(...old.blocks);
        frame.change = { op: "whole", body: { kind: "message", value } };
      }
      const edited = reducer.apply(frame);
      expect(edited.publication.linked.size).toBe(0);
      if (waiting)
        expect(edited.publication.stagedChange?.after?.tag).toBe(y11.tag);
      else expect(edited.publication.changed?.turnId).toBe("b");
      const ready = waiting
        ? reducer.apply({ kind: "offer", bodies: bodies(z) })
        : edited;
      expect(drawn(ready)).toEqual([
        ["a", "x10"],
        ["b", "y11"],
        ...(waiting ? [["b", "z10"]] : []),
      ]);
      expect(ready.publication.frozen).toEqual(new Set(["a"]));
      const complete = reducer.apply(turn([manifest("a")]));
      expect(complete.publication.frozen.size).toBe(0);
      expect(complete.publication.published.get("b")?.get(y)?.tag).toBe(
        y11.tag,
      );
    },
  );

  it.each(["retag", "move"])(
    "keeps the bytes of the frozen body after a %s and a staged edit",
    (mode) => {
      const reducer = createTurnReducer();
      reducer.apply(turn([manifest("a", x, y)], x, y));
      const moved = mode === "move";
      if (moved) reducer.apply(turn([manifest("a", x11), manifest("b", y)]));
      else {
        reducer.apply(turn([manifest("a", x11, y)]));
        reducer.apply({
          ...delta("a", y, y11.tag, ""),
          change: { op: "retag" },
        });
      }
      const owner = moved ? "b" : "a";
      const edit = reducer.apply(delta(owner, moved ? y : y11, "y12", "!"));
      const hint = edit.publication.stagedChange;
      expect(hint?.after?.tag).toBe("y12");
      expect(hint?.before).toBeUndefined();
      expect(drawn(edit)).toEqual([
        ["a", "x10"],
        ["a", "y10"],
      ]);
      const again = reducer.apply(
        delta(owner, message("y", "y12"), "y13", "!"),
      );
      expect(again.publication.stagedChange?.before).toBe(hint?.after);
    },
  );

  it("does not charge a consumed offer again as a new body", () => {
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest("a", x)], x));
    const offered = reducer.apply({ kind: "offer", bodies: bodies(x11) });
    const changed = reducer.apply({
      ...delta("a", x, x11.tag, ""),
      change: { op: "notice" },
    });
    expect(changed.publication.changed).toBeUndefined();
    expect(changed.publication.published.get("a")?.get(x)).toBe(
      [...offered.publication.staged][0],
    );
    expect([...changed.publication.staged]).toEqual([]);
  });

  it("evicts both selections and their pins while keeping unrelated owners", () => {
    const reducer = createTurnReducer();
    reducer.apply(
      turn([manifest("a", x, y), manifest("b", event)], x, y, event),
    );
    reducer.apply(turn([manifest("a", x11, y11)], y11));
    reducer.apply({ kind: "offer", bodies: bodies(message("x", "x12")) });
    const gone = reducer.apply({ kind: "evict", turnIds: ["a"] });
    expect(drawn(gone)).toEqual([["b", "event1"]]);
    expect(gone.targets.has("a")).toBe(false);
    expect(gone.publication.frozen.size).toBe(0);
    expect([...gone.publication.staged]).toEqual([]);
    const returned = reducer.apply(turn([manifest("other", x, y11)]));
    expect(returned.targets.get("other")?.missing).toEqual([x, y11]);
  });
});

describe("turn renames", () => {
  // Project the colliding owners from the two captured turn.started snapshots.
  it.each([
    {
      view: "Focused",
      before: "t/turn:a4e9e62c-a36c-4263-9e47-49dd4d68aab5",
      after: "t/turn-19",
      epoch: 21,
      revision: 4,
      ordinal: 35,
      id: "148706f1-3028-4336-b5ef-d7598c6b9c17",
      fromTag: "l_0b12b224-24f1-4b01-98e2-bb312b24e4af_4c",
      toTag: "l_0b12b224-24f1-4b01-98e2-bb312b24e4af_4d",
      eventId: "dbdc18db-0928-4b94-9d40-5159a2deb196",
      eventTag: "0Zbg4Gr5YKWUOK6j9wjbp1",
    },
    {
      view: "Detailed",
      before: "t/turn:50b86db1-963a-4e5a-b2ab-e1483252bb5e",
      after: "t/turn-15",
      epoch: 18,
      revision: 2,
      ordinal: 25,
      id: "bac870a3-b587-40bb-8fca-b039d04b3b72",
      fromTag: "l_099fd5e8-ac82-4a7f-aed4-b6a8ccd9436c_3g",
      toTag: "l_099fd5e8-ac82-4a7f-aed4-b6a8ccd9436c_3h",
      eventId: "c878471c-55ab-430c-ae05-07f87ac297ed",
      eventTag: "0KLF3VTMJ-4O4gHh1W2N3_",
    },
  ])(
    "swaps the $view provisional owner only when the renamed body and event arrive",
    (c) => {
      const reducer = createTurnReducer();
      const old = message(c.id, c.fromTag);
      const next = message(c.id, c.toTag);
      const started: RecordRef = {
        kind: "event",
        id: c.eventId,
        tag: c.eventTag,
      };
      function placement(id: string, epoch: number, indexRevision: number) {
        return {
          epoch,
          indexRevision,
          rows: [
            {
              rowId: "assistant:" + id.slice(2),
              ordinal: c.ordinal,
              context: {},
              hidden: false,
            },
          ],
        };
      }
      const previous = {
        ...manifest(c.before, old),
        placement: placement(c.before, c.epoch, c.revision),
      };
      const fresh = {
        ...manifest(c.after, next, started),
        placement: placement(c.after, c.epoch + 1, 0),
      };
      reducer.apply(turn([previous], old));
      const pending = reducer.apply({
        kind: "snapshot",
        turns: [fresh],
        liveTurnIds: [c.after],
        bodies: bodies(started),
      });
      expect(drawn(pending)).toEqual([[c.before, c.fromTag]]);
      expect(pending.publication.frozen).toEqual(new Set([c.before, c.after]));
      const ready = reducer.apply({ kind: "offer", bodies: bodies(next) });
      expect(drawn(ready)).toEqual([
        [c.after, c.toTag],
        [c.after, c.eventTag],
      ]);
      expect([...ready.targets.keys()]).toEqual([c.after]);
      expect(drawn(reducer.apply(turn([previous], old)))).toEqual(drawn(ready));
    },
  );

  it("leaves siblings with the old owner when a later revision claims only one key", () => {
    const reducer = createTurnReducer();
    reducer.apply(turn([manifest("a", x, y)], x, y));
    const next = manifest("b", x11);
    next.placement.indexRevision++;
    expect(drawn(reducer.apply(turn([next])))).toEqual([
      ["a", x.tag],
      ["a", y.tag],
    ]);
    expect(
      drawn(reducer.apply({ kind: "offer", bodies: bodies(x11) })).sort(),
    ).toEqual([
      ["a", y.tag],
      ["b", x11.tag],
    ]);
  });

  it("retires only the missing live owner when the roster empties", () => {
    const reducer = createTurnReducer();
    reducer.apply({
      kind: "snapshot",
      turns: [manifest("a", x), { ...manifest("b", y), terminal: true }],
      liveTurnIds: ["a"],
      bodies: bodies(x, y),
    });
    const settled = reducer.apply({
      kind: "snapshot",
      turns: [],
      position: { epoch: 2, indexRevision: 0 },
      liveTurnIds: [],
      bodies: bodies(),
    });
    expect(drawn(settled)).toEqual([["b", y.tag]]);
    expect([...settled.targets.keys()]).toEqual(["b"]);
    expect(drawn(reducer.apply(turn([manifest("a", x)], x)))).toEqual([
      ["b", y.tag],
    ]);
  });

  describe("an owner that the next snapshot no longer names", () => {
    const owner = (id: string, terminal: boolean, ordinal: number | null) => {
      const t = { ...manifest(id, x), terminal };
      t.placement.rows.push({
        rowId: "row-x",
        ordinal,
        hidden: false,
        context: {},
      });
      return t;
    };
    const named = (t: TurnManifest): TurnInput => ({
      kind: "snapshot",
      turns: [t],
      liveTurnIds: [t.turnId],
      bodies: bodies(x),
    });
    const after = (first: TurnInput, turns: TurnManifest[]) => {
      const reducer = createTurnReducer();
      reducer.apply(first);
      return reducer.apply({
        kind: "snapshot",
        turns,
        position: { epoch: 1, indexRevision: 4 },
        liveTurnIds: [],
        bodies: bodies(),
      });
    };

    it.each([
      ["a finished turn", named(owner("t/x", true, 0))],
      ["a sent message", named(owner("m/x", true, 0))],
      ["a running turn", named(owner("t/x", false, 0))],
      [
        "a running turn last seen in a frame",
        turn([owner("t/x", false, 0)], x),
      ],
    ])("keeps %s that has a place in the index", (_, first) => {
      const state = after(first, []);
      expect(drawn(state).map(([, tag]) => tag)).toEqual([x.tag]);
      expect(state.publication.frozen.size).toBe(0);
    });

    it("drops it at once when its manifest says it was removed", () => {
      const first = named(owner("m/x", true, 0));
      expect(drawn(after(first, [manifest("m/x")]))).toEqual([]);
    });

    it("drops a message without a place in the index", () => {
      expect(drawn(after(named(owner("m/x", true, null)), []))).toEqual([]);
    });
  });

  it("retains one picture through randomized repeated renames, delays and superseding moves", () => {
    const reducer = createTurnReducer();
    let seed = 359;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    let epoch = 1;
    let indexRevision = 4;
    let shown = ["t/start", x.tag];
    reducer.apply(turn([manifest(shown[0], x)], x));
    for (let i = 0; i < 180; i++) {
      if (random() % 3 === 0) {
        epoch++;
        indexRevision = 0;
      } else indexRevision++;
      const id = "t/" + i;
      const ref = message("x", "tag" + i);
      const t = manifest(id, ref);
      t.placement = { epoch, indexRevision, rows: [] };
      const immediate = random() % 3 === 0;
      const state = reducer.apply(turn([t], ...(immediate ? [ref] : [])));
      if (immediate) shown = [id, ref.tag];
      expect(drawn(state)).toEqual([shown]);
      if (random() % 3 || i === 179) {
        const ready = reducer.apply({ kind: "offer", bodies: bodies(ref) });
        shown = [id, ref.tag];
        expect(drawn(ready)).toEqual([shown]);
        expect(ready.targets.size).toBe(1);
        expect(ready.publication.linked.size).toBe(0);
      }
    }
  });
});
