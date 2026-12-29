import { describe, expect, it, vi } from "vitest";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import type { RecordRef } from "@traycer/protocol/host/agent/gui/subscribe-records";
import type {
  TaggedLedgerEntry,
  TurnPublication,
  TurnSelection,
} from "../turn-records";
import {
  applySkeletonChunk,
  emptyTranscriptWindow,
  evictTranscriptWindowToBudget,
  hydratedRecords,
  installTurnPublication,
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
        indexRevision: null,
        afterRowId: null,
        rows: [{ rowId: id, hidden: false, context: {}, ordinal }],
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
      publish(selection("a", null, m, e)),
    );
    expect(start.spans).toHaveLength(0);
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

  it("keeps the order of unindexed rows after a partial check and reconnect", () => {
    const a = selection("a", null, tagged(turnMessage("a", "first"), "a"));
    const b = selection("b", null, tagged(turnMessage("b", "second"), "b"));
    b.manifest.placement.afterRowId = "a";
    const start = installTurnPublication(
      emptyTranscriptWindow(),
      publish(a, b),
    );
    const checked = installTurnPublication(start, publish(b, a));
    const frozen = installTurnPublication(checked, {
      ...publish(b, a),
      frozen: new Set(["t/a", "t/b"]),
    });
    for (const window of [start, checked, frozen])
      expect(
        hydratedRecords(window).messages.map((message) => message.messageId),
      ).toEqual(["a", "b"]);
  });

  it("uses screen order to break ties between children of a shared anchor", () => {
    const parent = selection("parent", 0);
    const a = selection("a", null);
    const b = selection("b", null);
    a.manifest.placement.afterRowId = "parent";
    b.manifest.placement.afterRowId = "parent";
    const start = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 1 },
      publish(parent, a, b),
    );
    const checked = installTurnPublication(start, publish(parent, b, a));
    expect(checked.turnLayout?.rows).toEqual(start.turnLayout?.rows);
    const partial = installTurnPublication(checked, {
      ...publish(parent, b, a),
      frozen: new Set(["t/a"]),
    });
    expect(partial.turnLayout?.rows).toEqual(start.turnLayout?.rows);
  });

  it("preserves chains, independent roots, indexed rows and shared anchors through random partial checks", () => {
    let seed = 401;
    function random(max: number) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * max);
    }
    const group = (
      id: string,
      anchor: string | null,
      ordinal: number | null,
    ) => {
      const value = selection(id, ordinal, tagged(turnMessage(id, id), id));
      value.manifest.placement.afterRowId = anchor;
      return value;
    };
    const groups = [
      group("parent", null, null),
      group("a", "parent", null),
      group("b", "parent", null),
      group("c", "parent", null),
      group("child", "a", null),
      group("leaf", "child", null),
      group("other", null, null),
      group("first", null, 0),
      group("x", "first", null),
      group("y", "first", null),
      group("last", null, 1),
    ];
    let window = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 2 },
      publish(...groups),
    );
    const expected = [
      "parent",
      "a",
      "child",
      "leaf",
      "b",
      "c",
      "other",
      "first",
      "x",
      "y",
      "last",
    ];
    for (let i = 0; i < 32; i++) {
      const waiting = new Set(groups.map((group) => group.manifest.turnId));
      const checks = [...groups];
      do {
        window = installTurnPublication(window, {
          ...publish(...groups),
          frozen: new Set(waiting),
        });
        expect(window.turnLayout?.rows.map((row) => row.rowId)).toEqual(
          expected,
        );
        expect(
          hydratedRecords(window).messages.map((message) => message.messageId),
        ).toEqual(expected);
        if (!checks.length) break;
        const [checked] = checks.splice(random(checks.length), 1);
        waiting.delete(checked.manifest.turnId);
        groups.splice(groups.indexOf(checked), 1);
        groups.push(checked);
      } while (i % 2 === 0 || waiting.size === 0 || random(8) !== 1);
    }
  });

  it("inserts directly after the named row and never replays old anchors", () => {
    const anchored = (id: string, anchor: string | null) => {
      const value = selection(id, null);
      value.manifest.placement.afterRowId = anchor;
      return value;
    };
    const p = anchored("p", null),
      a = anchored("a", "p"),
      b = anchored("b", "p"),
      c = anchored("c", "p"),
      x = anchored("x", null);
    let current = installTurnPublication(
      emptyTranscriptWindow(),
      publish(p, a, b, x),
    );
    const order = (...groups: TurnSelection[]) => {
      current = installTurnPublication(current, publish(...groups));
      return current.turnLayout?.rows.map((row) => row.rowId);
    };
    expect(order(c, b, p, x, a)).toEqual(["p", "c", "a", "b", "x"]);
    const moved = anchored("b", "x");
    expect(order(c, a, x, moved, p)).toEqual(["p", "c", "a", "x", "b"]);
    expect(order(x, c, moved, a)).toEqual(["c", "a", "x", "b"]);
  });

  it("moves A after a frozen B immediately without reapplying B's old anchor", () => {
    const a = selection("a", null);
    const b = selection("b", null);
    b.manifest.placement.afterRowId = "a";
    const start = installTurnPublication(
      emptyTranscriptWindow(),
      publish(a, b),
    );
    const frozen = installTurnPublication(start, {
      ...publish(a, b),
      frozen: new Set(["t/a", "t/b"]),
    });
    const moved = selection("a", null);
    moved.manifest.placement.afterRowId = "b";
    const next = installTurnPublication(frozen, {
      ...publish(b, moved),
      frozen: new Set(["t/b"]),
    });
    expect(next.turnLayout?.rows.map((row) => row.rowId)).toEqual(["b", "a"]);
    const unknown = selection("a", null);
    unknown.manifest.placement.afterRowId = "unknown";
    const orphaned = installTurnPublication(next, publish(unknown, b));
    expect(orphaned.turnLayout?.rows.map((row) => row.rowId)).toEqual([
      "b",
      "a",
    ]);
  });

  it("never loses a row between random partial moves, reconnects and a replacement index", () => {
    let seed = 13149;
    function random(max: number) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * max);
    }
    const ids = ["a", "b", "c", "d", "x"];
    function chain(order: string[]) {
      return order.map((id, index) => {
        const group = selection(id, null, tagged(turnMessage(id, id), id));
        group.manifest.placement.afterRowId = order[index - 1] ?? null;
        return group;
      });
    }
    for (let iteration = 0; iteration < 80; iteration++) {
      const desired = [...ids];
      for (let i = desired.length - 1; i > 0; i--) {
        const j = random(i + 1);
        [desired[i], desired[j]] = [desired[j], desired[i]];
      }
      const groups = chain(ids);
      const checks = chain(desired);
      const waiting = new Set(groups.map((g) => g.manifest.turnId));
      const start = installTurnPublication(
        { ...emptyTranscriptWindow(), rowCount: ids.length },
        publish(...groups),
      );
      let window = installTurnPublication(start, {
        ...publish(...groups),
        frozen: new Set(waiting),
      });
      const indexAt = random(checks.length + 1);
      for (let i = 0; i <= ids.length; i++) {
        if (i === indexAt) {
          window = applySkeletonChunk(window, {
            epoch: 0,
            fromOrdinal: 0,
            isFinal: true,
            entries: desired.map((rowId) => ({
              rowId,
              role: "assistant",
              createdAt: 0,
              byteLength: 1,
              bodyDigest: rowId,
            })),
          });
          expect(window.turnLayout?.rows.map((row) => row.rowId)).toEqual(
            desired,
          );
        }
        if (checks.length) {
          const [group] = checks.splice(random(checks.length), 1);
          const id = group.manifest.turnId;
          waiting.delete(id);
          groups.splice(
            groups.findIndex((g) => g.manifest.turnId === id),
            1,
          );
          groups.push(group);
          window = installTurnPublication(window, {
            ...publish(...groups),
            frozen: new Set(waiting),
          });
        }
        const order = window.turnLayout?.rows.map((row) => row.rowId) ?? [];
        expect([...order].sort()).toEqual(ids);
        expect(
          hydratedRecords(window).messages.map((message) => message.messageId),
        ).toEqual(order);
        const unchanged = installTurnPublication(window, {
          ...publish(...groups),
          frozen: new Set(waiting),
        });
        expect(unchanged.turnLayout?.rows).toEqual(window.turnLayout?.rows);
      }
      expect(window.turnLayout?.rows.map((row) => row.rowId)).toEqual(desired);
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
