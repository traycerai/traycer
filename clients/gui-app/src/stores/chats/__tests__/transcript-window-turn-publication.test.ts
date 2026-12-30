import {
  addOpeningPart,
  openingRows,
  type OpeningPart,
} from "../opening-positions";
import { describe, expect, it, vi } from "vitest";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import type { RecordRef } from "@traycer/protocol/host/agent/gui/subscribe-records";
import type {
  TaggedLedgerEntry,
  TurnPublication,
  TurnSelection,
} from "../turn-records";
import {
  applyIndexChange,
  applySkeletonChunk,
  applyWindowedSnapshot,
  type TranscriptWindow,
  emptyTranscriptWindow,
  evictTranscriptWindowToBudget,
  hydratedRecords,
  installTurnPublication,
  isStaleRecordChunk,
  messagesRewrittenInPlace,
  planTranscriptHydration,
  retireRows,
  touchTranscriptRange,
  transcriptWindowChargedBytes,
  updateWindowMessage,
} from "../transcript-window";
import { createChatOwnedStateAccount } from "../../replica-memory/chat-owned-state-account";
import { turnEvent, turnMessage } from "./range-record-fixtures";

function tagged(
  record: TaggedLedgerEntry["record"],
  tag: string,
): TaggedLedgerEntry {
  return {
    record,
    tag,
    bytes: recordByteLength(record),
    servedAt: 1,
    touchedAt: 1,
  };
}
function selection(
  id: string,
  ordinal: number | null,
  ...entries: TaggedLedgerEntry[]
): TurnSelection {
  const order: RecordRef[] = entries.map(({ record, tag }) =>
    "role" in record
      ? { kind: "message", id: record.messageId, tag }
      : { kind: "event", id: record.eventId, tag },
  );
  return {
    manifest: {
      turnId: "t/" + id,
      state: "present",
      terminal: false,
      order,
      placement: {
        epoch: 0,
        indexRevision: 0,
        rows: [{ rowId: id, hidden: ordinal === null, context: {}, ordinal }],
      },
    },
    entries: () => entries,
    get: (key) =>
      entries[
        order.findIndex((ref) => ref.kind === key.kind && ref.id === key.id)
      ],
  };
}
function publish(...groups: TurnSelection[]): TurnPublication {
  return {
    published: new Map(groups.map((group) => [group.manifest.turnId, group])),
    linked: new Map(),
    frozen: new Set(),
    staged: [],
    transferBytes: 0,
  };
}
const visible = { fromOrdinal: 0, toOrdinal: 1 };
describe("manifest window", () => {
  it("keeps an unindexed record once, through pruning, placement and a legacy rewrite attempt", () => {
    const m = tagged(turnMessage("a", "word"), "m");
    const e = tagged(turnEvent("a", "a"), "e");
    const start = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 1 },
      publish(selection("a", 0, m, e)),
    );
    expect(start.spans).toHaveLength(1);
    expect(start.liveMessages).toHaveLength(0);
    expect(hydratedRecords(start).messages).toEqual([m.record]);
    expect(start.records.messages.get("a")).toBe(m);
    expect(start.records.events.get("a")).toBe(e);
    const seated = applySkeletonChunk(start, {
      epoch: 0,
      fromOrdinal: 0,
      isFinal: true,
      entries: [
        {
          rowId: "a",
          role: "assistant",
          createdAt: 0,
          byteLength: 100,
          bodyDigest: "changed",
        },
      ],
    });
    expect(seated.spans).toHaveLength(1);
    expect(planTranscriptHydration(seated, visible, [])).toBeNull();
    const touched = touchTranscriptRange(retireRows(seated, [0]), visible);
    expect(touched.records.messages.get("a")).toBe(m);
    expect(
      updateWindowMessage(touched, "a", () => turnMessage("a", "wrong"), null)
        .window,
    ).toBe(touched);
    expect(hydratedRecords(touched).events).toEqual([e.record]);
    expect(transcriptWindowChargedBytes(touched)).toBe(m.bytes + e.bytes);
  });

  function placed(id: string, ordinal: number, revision: number) {
    const group = selection(id, ordinal, tagged(turnMessage(id, id), id));
    group.manifest.placement.indexRevision = revision;
    return group;
  }
  it("projects overlapping opening parts in every order with mixed cuts and late bodies", () => {
    let seed = 254;
    const pick = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const old = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const tail = { from: 6, ids: ["g", "h"], revision: 40 };
    const runs = [
      { from: 0, ids: ["new-a", "new-b", "b"], revision: 41 },
      { from: 2, ids: ["new-c", "a", "d"], revision: 42 },
      { from: 5, ids: ["new-f", "c", "new-h"], revision: 43 },
    ];
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const order of orders.flatMap((permutation) =>
      Array.from({ length: 12 }, () => permutation),
    )) {
      const indexes = [tail, ...order.map((i) => runs[i])];
      const frozen = new Set<string>();
      const bodies = old.map((id, ordinal) => {
        const taggedBefore = pick(4) !== 0;
        if (taggedBefore) frozen.add("t/" + id);
        return selection(
          id,
          ordinal,
          tagged(turnMessage(id, id), taggedBefore ? "previous-" + id : ""),
        );
      });
      const fallback = old.map((rowId, at) => ({
        rowId,
        at,
        turnId: "t/" + rowId,
        ordinal: null,
        hidden: false,
      }));
      const available = new Set(old);
      const late: { id: string; at: number }[] = [];
      const index = new Map<number, { revision: number; id: string }>();
      let parts: readonly OpeningPart[] = [];
      function check() {
        const placed = new Set([...index.values()].map(({ id }) => id));
        const expected = old.flatMap((id, at) => {
          const current = index.get(at);
          if (current && available.has(current.id)) return [[at, current.id]];
          return placed.has(id) ? [] : [[at, id]];
        });
        const actual = openingRows(
          { parts, fallback },
          { ...publish(...bodies), frozen },
        );
        expect(actual.map((row) => [row.at, row.rowId])).toEqual(expected);
      }
      function deliver() {
        const [{ id, at }] = late.splice(pick(late.length), 1);
        available.add(id);
        bodies.push(placed(id, at, 43));
        check();
      }
      for (const { from, ids, revision } of indexes) {
        const entries = ids.map((rowId) => ({ rowId }));
        parts = addOpeningPart(parts, { fromOrdinal: from, entries }, revision);
        for (const [offset, id] of ids.entries()) {
          const at = offset + from;
          if ((index.get(at)?.revision ?? 0) <= revision)
            index.set(at, { id, revision });
          if (!old.includes(id)) late.push({ id, at });
        }
        check();
        if (late.length && pick(3) !== 0) deliver();
      }
      while (late.length) deliver();
    }
  });
  function order(window: TranscriptWindow) {
    return window.turnLayout?.rows.map((row) => row.rowId) ?? [];
  }
  function chunk(
    window: TranscriptWindow,
    fromOrdinal: number,
    ids: string[],
    recordIndexRevision: number,
  ) {
    return applySkeletonChunk(window, {
      epoch: window.epoch,
      fromOrdinal,
      recordIndexRevision,
      isFinal: fromOrdinal + ids.length === window.rowCount,
      entries: ids.map((rowId) => ({
        rowId,
        role: "assistant",
        createdAt: 0,
        byteLength: 1,
        bodyDigest: rowId,
      })),
    });
  }
  function rebuild(
    window: TranscriptWindow,
    recordGeneration: number,
    recordIndexRevision: number,
  ) {
    return applyWindowedSnapshot(
      window,
      {
        epoch: 0,
        rowCount: window.rowCount,
        recordGeneration,
        recordIndexRevision,
        indexRevision: null,
        tail: { fromOrdinal: window.rowCount, messages: [], events: [] },
      },
      null,
      null,
    );
  }

  it("uses the new manifest before a missing neighbour arrives and skips hidden unlisted rows", () => {
    const a = placed("a", 2, 3),
      x = placed("x", 1, 3),
      p = placed("p", 0, 3),
      hidden = selection("hidden", null);
    const start = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 3 },
      publish(a, hidden, x),
    );
    expect(order(start)).toEqual(["x", "a"]);
    const next = installTurnPublication(start, publish(a, x, hidden, p));
    expect(order(next)).toEqual(["p", "x", "a"]);
    expect(
      order(installTurnPublication(next, publish(x, p, a, hidden))),
    ).toEqual(order(next));
  });

  it("reverses the whole order in one frame ahead of an older index", () => {
    const ids = ["a", "b", "c", "d"];
    const start = chunk({ ...emptyTranscriptWindow(), rowCount: 4 }, 0, ids, 1);
    const before = installTurnPublication(
      start,
      publish(...ids.map((id, i) => placed(id, i, 1))),
    );
    const after = installTurnPublication(
      before,
      publish(...ids.map((id, i) => placed(id, 3 - i, 2))),
    );
    expect(order(after)).toEqual(["d", "c", "b", "a"]);
    expect(order(chunk(after, 0, ids, 3))).toEqual(ids);
  });

  it("keeps stale neighbours behind the whole split until their new index seats arrive", () => {
    const b = placed("b", 1, 1),
      c = placed("c", 2, 1);
    const start = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 5 },
      publish(placed("a", 0, 1), b, c),
    );
    const split = placed("a", 0, 2);
    split.manifest.placement.rows.push({
      rowId: "second",
      ordinal: 2,
      hidden: false,
      context: {},
    });
    const groups = [b, c, placed("x", 1, 2), split];
    const next = installTurnPublication(start, publish(...groups));
    expect(order(next)).toEqual(["a", "x", "second", "b", "c"]);
    const first = chunk(next, 0, ["a", "x"], 2);
    expect(order(first)).toEqual(order(next));
    const last = chunk(first, 2, ["second", "c", "b"], 2);
    expect(order(last)).toEqual(["a", "x", "second", "c", "b"]);
    expect(order(installTurnPublication(last, publish(...groups)))).toEqual(
      order(last),
    );
  });

  it("falls back past a removed group and never compares a prior epoch", () => {
    const a = placed("a", 0, 92),
      b = placed("b", 1, 92),
      c = placed("c", 2, 92);
    const before = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 3 },
      publish(a, b, c),
    );
    const fresh = placed("a", 1, 1),
      x = placed("x", 0, 1);
    fresh.manifest.placement.epoch = x.manifest.placement.epoch = 1;
    const next = installTurnPublication(
      { ...before, epoch: 1 },
      publish(c, fresh, x),
    );
    expect(order(next)).toEqual(["x", "a", "c"]);
    expect(next.turnLayout?.rows.map((row) => row.ordinal)).toEqual([
      0,
      1,
      null,
    ]);
  });

  it("restores an evicted group to its ordinal", () => {
    const groups = ["x", "a", "b", "c"].map((id, i) => placed(id, i, 3));
    const start = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 4 },
      publish(...groups),
    );
    const evicted = evictTranscriptWindowToBudget(
      start,
      0,
      { fromOrdinal: 1, toOrdinal: 3 },
      [],
    );
    expect(order(evicted)).toEqual(["a", "b", "c"]);
    expect(
      order(installTurnPublication(evicted, publish(...groups.reverse()))),
    ).toEqual(order(start));
  });

  it("does not compare a restarted counter to a frozen manifest or inherited index suffix", () => {
    const old = placed("a", 0, 99),
      b = placed("b", 1, 99);
    const start = installTurnPublication(
      chunk(
        rebuild({ ...emptyTranscriptWindow(), rowCount: 2 }, 1, 99),
        0,
        ["a", "b"],
        99,
      ),
      publish(old, b),
    );
    const frozen = installTurnPublication(start, {
      ...publish(old, b),
      frozen: new Set(["t/a", "t/b"]),
    });
    const fresh = rebuild(frozen, 2, 1);
    expect(order(fresh)).toEqual(["a", "b"]);
    expect(fresh.turnLayout?.rows.map((row) => row.ordinal)).toEqual([
      null,
      null,
    ]);
    const partial = chunk(fresh, 0, ["b"], 1);
    expect(partial.turnLayout?.rows.map((row) => row.ordinal)).toEqual([
      null,
      0,
    ]);
    const checked = installTurnPublication(partial, {
      ...publish(placed("a", 1, 1), b),
      frozen: new Set(["t/b"]),
    });
    expect(order(checked)).toEqual(["b", "a"]);
    expect(order(chunk(checked, 1, ["a"], 1))).toEqual(order(checked));
  });

  it("orders a new epoch from its manifests before the old index is replaced", () => {
    const old = chunk(
      rebuild({ ...emptyTranscriptWindow(), rowCount: 2 }, 1, 90),
      0,
      ["a", "b"],
      90,
    );
    const initial = installTurnPublication(
      old,
      publish(placed("a", 0, 90), placed("b", 1, 90)),
    );
    const next = ["a", "x", "b"].map((id, i) => {
      const group = placed(id, i, 1);
      group.manifest.placement.epoch = 1;
      return group;
    });
    const early = installTurnPublication(initial, publish(...next));
    expect(early.epoch).toBe(0);
    expect(order(early)).toEqual(["a", "x", "b"]);
    expect(
      order(installTurnPublication(early, publish(...next.reverse()))),
    ).toEqual(order(early));
  });

  it("refuses an older part without overwriting a newer index change", () => {
    const initial = installTurnPublication(
      rebuild({ ...emptyTranscriptWindow(), rowCount: 2 }, 1, 1),
      publish(placed("a", 0, 1), placed("b", 1, 1)),
    );
    const prefix = chunk(initial, 0, ["a"], 1);
    const updated = applyIndexChange(prefix, {
      epoch: 0,
      rowCount: 2,
      indexRevision: 2,
      activeTurnId: null,
      changes: [
        {
          type: "updated",
          entries: [
            {
              ordinal: 1,
              entry: {
                role: "assistant",
                rowId: "b",
                createdAt: 0,
                byteLength: 1,
                bodyDigest: "two",
              },
            },
          ],
        },
      ],
    });
    expect(
      isStaleRecordChunk(updated, { epoch: 0, recordIndexRevision: 1 }),
    ).toBe(true);
    expect(
      isStaleRecordChunk(updated, { epoch: 0, recordIndexRevision: 2 }),
    ).toBe(false);
    expect(isStaleRecordChunk(updated, { epoch: 0 })).toBe(false);
    const refused = chunk(updated, 1, ["b"], 1);
    expect(refused.invalidated).toBe(true);
    expect(refused.skeleton).toBe(updated.skeleton);
    expect(refused.turnLayout).toBe(updated.turnLayout);
    expect(refused.skeletonStreamCoveredThrough).toBe(1);
  });

  it("isolates a restarted counter even if the freeze follows the snapshot", () => {
    const old = publish(placed("a", 0, 99), placed("b", 1, 99));
    const before = installTurnPublication(
      rebuild({ ...emptyTranscriptWindow(), rowCount: 2 }, 1, 99),
      old,
    );
    const restart = rebuild(before, 2, 1);
    const frozen = installTurnPublication(restart, {
      ...old,
      frozen: new Set(old.published.keys()),
    });
    expect(order(chunk(frozen, 0, ["b", "a"], 1))).toEqual(["b", "a"]);
  });

  function interleaved(ids: string[], revision: number) {
    const groups = new Map<string, TurnSelection>();
    for (const [ordinal, rowId] of ids.entries()) {
      const id = rowId[0];
      const existing = groups.get(id);
      if (existing)
        existing.manifest.placement.rows.push({
          rowId,
          ordinal,
          hidden: false,
          context: {},
        });
      else {
        const group = placed(id, ordinal, revision);
        group.manifest.placement.rows[0].rowId = rowId;
        groups.set(id, group);
      }
    }
    return [...groups.values()];
  }

  it.each(["a,b,a2,c,d", "a,b,a2,b2,c"])(
    "holds interleaved rows after each prefix of %s",
    (list) => {
      const ids = list.split(",");
      const groups = interleaved(ids, 1);
      const publication = publish(...groups);
      const frozen = {
        ...publication,
        frozen: new Set(publication.published.keys()),
      };
      const before = installTurnPublication(
        rebuild({ ...emptyTranscriptWindow(), rowCount: ids.length }, 1, 1),
        publication,
      );
      let window = rebuild(installTurnPublication(before, frozen), 2, 1);
      for (const [i, id] of ids.entries()) {
        window = chunk(window, i, [id], 1);
        expect(order(window)).toEqual(ids);
        window = installTurnPublication(window, { ...frozen });
        expect(order(window)).toEqual(ids);
      }
    },
  );

  it("extends only the final seat of a turn split around another turn", () => {
    const [a, b, c] = interleaved(["a", "b", "a2", "c"], 1);
    const before = installTurnPublication(
      emptyTranscriptWindow(),
      publish(a, b, c),
    );
    const desired = ["a", "b", "a2", "x", "a3", "c"];
    const [split, , x] = interleaved(desired, 2);
    const next = installTurnPublication(before, publish(c, x, b, split));
    expect(order(next)).toEqual(desired);
    expect(
      order(installTurnPublication(next, publish(split, b, x, c))),
    ).toEqual(desired);
  });

  it("replays from the snapshot base without overwriting a later part", () => {
    const before = installTurnPublication(
      rebuild({ ...emptyTranscriptWindow(), rowCount: 2 }, 1, 4),
      publish(placed("b", 0, 4), placed("a", 1, 4)),
    );
    const prefix = chunk(before, 0, ["b"], 4);
    const later = chunk(prefix, 1, ["a"], 6);
    expect(later.indexRevision).toBe(4);
    expect(later.turnLayout?.rows.map((row) => row.ordinal)).toEqual([null, 1]);
    const replay = applyIndexChange(later, {
      epoch: 0,
      rowCount: 2,
      indexRevision: 5,
      activeTurnId: null,
      changes: [
        {
          type: "updated",
          entries: ["b", "a"].map((rowId, ordinal) => ({
            ordinal,
            entry: {
              role: "assistant",
              rowId,
              createdAt: 0,
              byteLength: 1,
              bodyDigest: "five",
            },
          })),
        },
      ],
    });
    expect(replay.skeleton.map((row) => row?.bodyDigest)).toEqual([
      "five",
      "a",
    ]);
    expect(replay.turnLayout?.rows.map((row) => row.ordinal)).toEqual([
      null,
      1,
    ]);
    const caught = applyIndexChange(replay, {
      epoch: 0,
      rowCount: 2,
      indexRevision: 6,
      activeTurnId: null,
      changes: [],
    });
    expect(caught.turnLayout?.rows.map((row) => row.ordinal)).toEqual([0, 1]);
  });

  it("preserves every row on each random partial check, index chunk and replay", () => {
    let seed = 13149;
    function random(max: number) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * max);
    }
    function shuffle(input: string[]) {
      const result = [...input];
      for (let i = result.length - 1; i > 0; i--) {
        const j = random(i + 1);
        [result[i], result[j]] = [result[j], result[i]];
      }
      return result;
    }
    const ids = ["a", "a2", "b", "b2", "c", "d", "x"];
    for (let iteration = 0; iteration < 400; iteration++) {
      const reconnect = iteration % 2 === 0;
      const revision = reconnect ? 99 : 1;
      const initial = shuffle(ids);
      const groups = interleaved(initial, revision);
      let window = installTurnPublication(
        chunk(
          rebuild(
            { ...emptyTranscriptWindow(), rowCount: ids.length },
            0,
            revision,
          ),
          0,
          initial,
          revision,
        ),
        publish(...groups),
      );
      const desired = shuffle(ids);
      const pending = interleaved(desired, 2);
      const statement = (wire: TurnSelection[]) => ({
        ...publish(...wire),
        frozen: new Set(pending.map((g) => g.manifest.turnId)),
      });
      window = installTurnPublication(window, statement(groups));
      if (reconnect) window = rebuild(window, 1, 2);
      expect(order(window)).toEqual(initial);
      let from = 0;
      while (pending.length || from < ids.length) {
        if (!pending.length || (from < ids.length && random(2) === 0)) {
          if (!from && !reconnect) window = rebuild(window, 0, 2);
          const count = 1 + random(ids.length - from);
          window = chunk(window, from, desired.slice(from, from + count), 2);
          from += count;
        } else {
          const [next] = pending.splice(random(pending.length), 1);
          groups.splice(
            groups.findIndex((g) => g.manifest.turnId === next.manifest.turnId),
            1,
          );
          groups.push(next);
          window = installTurnPublication(window, statement(groups));
        }
        const shown = order(window);
        expect([...shown].sort()).toEqual(ids);
        expect(
          hydratedRecords(window).messages.map((m) => m.messageId),
        ).toEqual([...new Set(shown.map((id) => id[0]))]);
        const fresh = new Set(desired.slice(0, from));
        const { frozen } = statement(groups);
        for (const group of groups) {
          if (frozen.has(group.manifest.turnId)) continue;
          for (const row of group.manifest.placement.rows) fresh.add(row.rowId);
        }
        expect(shown.filter((id) => fresh.has(id))).toEqual(
          desired.filter((id) => fresh.has(id)),
        );
        expect(
          order(
            installTurnPublication(window, statement(groups.slice().reverse())),
          ),
        ).toEqual(shown);
      }
      expect(order(window)).toEqual(desired);
    }
  });

  it("evicts an unseen staged group while preserving demanded targets and offers", () => {
    const cold = tagged(turnMessage("a", "a".repeat(9 * 1024 * 1024)), "10");
    const hot = tagged(turnMessage("b", "waiting"), "11");
    const offer = tagged(turnMessage("c", "available"), "12");
    const pending = (id: string, ordinal: number, entry: TaggedLedgerEntry) => {
      const target = selection(id, ordinal, entry);
      const missing: RecordRef = {
        kind: "message",
        id: id + "-sibling",
        tag: "13",
      };
      return {
        ...target,
        manifest: {
          ...target.manifest,
          order: [...target.manifest.order, missing],
        },
        missing: [missing],
      };
    };
    const targets = new Map([
      ["t/a", pending("a", 0, cold)],
      ["t/b", pending("b", 1, hot)],
    ]);
    const publication = {
      ...publish(),
      targets,
      offers: [offer].values(),
      staged: [offer, cold, hot],
      frozen: new Set(targets.keys()),
    };
    const window = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 3 },
      publication,
    );
    const budget = 8 * 1024 * 1024;
    const protect = evictTranscriptWindowToBudget(window, budget, visible, [1]);
    expect(protect.hydratedBytes).toBe(cold.bytes + hot.bytes + offer.bytes);
    const next = evictTranscriptWindowToBudget(
      window,
      budget,
      { fromOrdinal: 1, toOrdinal: 2 },
      [],
    );
    expect(next.hydratedBytes).toBe(hot.bytes + offer.bytes);
    expect(next.turns?.frozen).toEqual(new Set(["t/b"]));
    expect(next.turns?.targets?.has("t/a")).toBe(false);
    expect([...(next.turns?.staged ?? [])]).toEqual([offer, hot]);
    expect(next.evictionTerminal).toBe("none");
  });

  it("charges a visible 9 MiB replacement once per body through reconnect, then releases the old picture and cold group", () => {
    const old = tagged(turnMessage("a", "a".repeat(9 * 1024 * 1024)), "a10");
    const next = tagged(turnMessage("a", "b".repeat(9 * 1024 * 1024)), "a11");
    const tail = tagged(turnMessage("b", "tail"), "b");
    const b = selection("b", 1, tail);
    const before = publish(selection("a", 0, old), b);
    let window = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 2 },
      before,
    );
    for (let i = 0; i < 4; i++) {
      window = installTurnPublication(window, {
        ...before,
        frozen: new Set(["t/a"]),
        staged: [old, next, next],
        transferBytes: 500,
      });
      window = evictTranscriptWindowToBudget(
        window,
        8 * 1024 * 1024,
        visible,
        [],
      );
      expect(window.hydratedBytes).toBe(
        old.bytes + next.bytes + tail.bytes + 500,
      );
      expect(planTranscriptHydration(window, visible, [])).toEqual(visible);
      expect(hydratedRecords(window).messages[0]).toBe(old.record);
    }
    window = installTurnPublication(
      window,
      publish(selection("a", 0, next), b),
    );
    expect(window.hydratedBytes).toBe(next.bytes + tail.bytes);
    expect(window.records.messages.get("a")).toBe(next);
    window = evictTranscriptWindowToBudget(window, 8 * 1024 * 1024, null, []);
    expect(window.hydratedBytes).toBe(tail.bytes);
    expect(window.records.messages.has("a")).toBe(false);
    expect([...(window.turns?.published.keys() ?? [])]).toEqual(["t/b"]);
    expect(
      evictTranscriptWindowToBudget(window, 8 * 1024 * 1024, null, []),
    ).toBe(window);
  });

  it("updates a staged charge without walking the frozen selection", () => {
    const old = tagged(turnMessage("a", "old"), "old");
    const before = tagged(turnMessage("a", "first"), "11");
    const after = tagged(turnMessage("a", "first word"), "12");
    const publication = {
      ...publish(selection("a", 0, old)),
      frozen: new Set(["t/a"]),
      staged: [before],
    };
    const window = installTurnPublication(emptyTranscriptWindow(), publication);
    const iterate = vi.fn(() => [after].values());
    const next = installTurnPublication(window, {
      ...publication,
      staged: { [Symbol.iterator]: iterate },
      stagedChange: {
        turnId: "t/a",
        ref: { kind: "message", id: "a", tag: "12" },
        before,
        after,
      },
    });
    expect(iterate).not.toHaveBeenCalled();
    expect(next.hydratedBytes).toBe(old.bytes + after.bytes);
    expect(next.turnLayout).toBe(window.turnLayout);
    expect(next.records.messages.get("a")).toBe(old);
  });

  it("retains the other owner of a visible group and evicts them together", () => {
    const turns = publish(
      ...["a", "b", "c"].map((id, i) =>
        selection(id, i, tagged(turnMessage(id, id), id)),
      ),
    );
    const owners = new Set(["t/a", "t/b"]);
    const held = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 3 },
      {
        ...turns,
        linked: new Map([
          ["t/a", owners],
          ["t/b", owners],
        ]),
      },
    );
    expect(
      evictTranscriptWindowToBudget(held, 0, visible, []).records.messages.size,
    ).toBe(3);
    expect(
      evictTranscriptWindowToBudget(held, 0, null, []).records.messages.size,
    ).toBe(1);
  });

  it("does not enumerate proof, blocks or unrelated records for one token among 2,000 blocks", () => {
    const base = turnMessage("a", "abc");
    if (base.role !== "assistant") throw new Error("fixture");
    const blocks = Array.from({ length: 2000 }, (_, i) => ({
      ...base.blocks[0],
      blockId: String(i),
    }));
    const first = tagged({ ...base, blocks }, "10");
    const b = selection("b", 1, tagged(turnMessage("b", "unchanged"), "b"));
    const before = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 2 },
      publish(selection("a", 0, first), b),
    );
    const unrelated = vi.spyOn(b, "get");
    const walk = vi.spyOn(b, "entries");
    const readBlocks = vi.fn(() => blocks);
    function step(prev: typeof before, tag: string) {
      const entry = {
        ...first,
        record: {
          ...base,
          get blocks() {
            return readBlocks();
          },
        },
        bytes: first.bytes + 1,
        tag,
      };
      const group = selection("a", 0, entry);
      const enumerate = vi.spyOn(group, "entries");
      const next = installTurnPublication(prev, {
        ...publish(group, b),
        changed: { turnId: "t/a", ref: group.manifest.order[0] },
      });
      expect(enumerate).not.toHaveBeenCalled();
      expect(next.records.messages.get("a")).toBe(entry);
      expect(next.hydratedBytes).toBe(before.hydratedBytes + 1);
      return next;
    }
    const middle = step(before, "11");
    const after = step(middle, "12");
    expect(unrelated).not.toHaveBeenCalled();
    expect(walk).not.toHaveBeenCalled();
    expect(readBlocks).not.toHaveBeenCalled();
    expect(before.records.messages.get("a")).toBe(first);
    expect(messagesRewrittenInPlace(before.records, after.records)).toEqual(
      new Set(["a"]),
    );
    expect(after.spans).toBe(before.spans);
    expect(after.skeleton).toBe(before.skeleton);
    expect(after.records.revision).toBe(before.records.revision);
    expect(hydratedRecords(after).events).toBe(hydratedRecords(before).events);
    expect(hydratedRecords(after).rowContext).toBe(
      hydratedRecords(before).rowContext,
    );
    expect(after.messageUpdate?.indices).toEqual([0]);
    expect(after.messageUpdate).toBe(middle.messageUpdate);
  });

  it("certifies both assistant positions to a second tile that skipped a sibling update", () => {
    const message = (id: string, tag: string) => {
      const record = turnMessage("a", tag);
      if (record.role !== "assistant") throw new Error("fixture");
      return tagged({ ...record, messageId: id }, tag);
    };
    let x = message("x", "10");
    let y = message("y", "20");
    let other = tagged(turnMessage("other", "outside"), "30");
    const publication = () =>
      publish(selection("a", 0, x, y), selection("other", 1, other));
    let window = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 2 },
      publication(),
    );
    const update = (turnId: string, id: string, entry: TaggedLedgerEntry) => {
      window = installTurnPublication(window, {
        ...publication(),
        changed: { turnId, ref: { kind: "message", id, tag: entry.tag } },
      });
      const proof = window.messageUpdate;
      if (!proof?.rest) throw new Error("missing projection token");
      return proof;
    };
    const tile = () => {
      let rest: object | undefined;
      let messages = [...hydratedRecords(window).messages];
      return (proof: NonNullable<typeof window.messageUpdate>) => {
        const current = hydratedRecords(window).messages;
        if (proof.rest === rest)
          for (const index of proof.indices) messages[index] = current[index];
        else messages = [...current];
        rest = proof.rest;
        expect(messages).toEqual(current);
      };
    };
    const detailed = tile();
    const focused = tile();
    x = message("x", "11");
    const first = update("t/a", "x", x);
    detailed(first);
    focused(first);
    y = message("y", "21");
    detailed(update("t/a", "y", y));
    x = message("x", "12");
    const both = update("t/a", "x", x);
    expect(both.rest).toBe(first.rest);
    expect(both.indices).toEqual([0, 1]);
    detailed(both);
    focused(both);
    other = tagged(turnMessage("other", "chart"), "31");
    detailed(update("t/other", "other", other));
    x = message("x", "13");
    const after = update("t/a", "x", x);
    expect(after.rest).not.toBe(first.rest);
    detailed(after);
    focused(after);
  });

  it("charges the transfer and decode peak until ownership passes to the window", () => {
    const account = createChatOwnedStateAccount();
    const size = account.size();
    const peak = { rawBytes: 500, estimatedHeapBytes: 1500 };
    expect(account.updateTurnTransferSize(peak)).toBe(true);
    expect(account.updateTurnTransferSize(peak)).toBe(false);
    expect(account.size()).toEqual({
      rawBytes: size.rawBytes + 500,
      estimatedHeapBytes: size.estimatedHeapBytes + 1500,
    });
    account.updateTurnTransferSize({ rawBytes: 0, estimatedHeapBytes: 0 });
    expect(account.size()).toEqual(size);
  });
});
