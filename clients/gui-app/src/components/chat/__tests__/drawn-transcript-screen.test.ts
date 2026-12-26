import { describe, expect, it } from "vitest";
import {
  forgetDrawnScreens,
  rememberDrawnScreen,
} from "@/stores/chats/drawn-screen";
import { heldPresentation } from "../drawn-transcript-screen";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  visibleOrdinalRange,
} from "@/stores/chats/transcript-list-rows";

const identity = { epicId: "task", chatId: "chat", tileInstanceId: "tile" };
const ids = ["a", "b", "c", "d"];
const rendered = ids.map(model);
rendered[3].runState = "running";
const complete = windowOf({
  skeleton: ids.map(skeletonEntry),
  rowCount: 4,
  spans: [span(0, ids)],
  skeletonComplete: true,
  invalidated: false,
});
const screen = transcriptListRows({
  window: complete,
  rendered,
  splitLongTurns: true,
  oldHistory: null,
});
const rebuilding = {
  ...windowOf({
    skeleton: [skeletonEntry("before"), skeletonEntry("a")],
    rowCount: 5,
    spans: [],
    skeletonComplete: false,
    invalidated: false,
  }),
  skeletonStreamCoveredThrough: 2,
};
const gaps = transcriptListRows({
  window: rebuilding,
  rendered: [],
  splitLongTurns: true,
  oldHistory: null,
});

describe("the screen held during a replacement", () => {
  it("draws current text once at the moved reader's position, including a send still without an ordinal", () => {
    const owner = {};
    rememberDrawnScreen({
      owner,
      identity,
      rows: screen,
      first: 0,
      last: 3,
      epoch: 1,
      atEnd: true,
    });
    const streaming = { ...model("d"), content: "new token" };
    const pending = model("pending");
    const pendingRows = transcriptListRows({
      window: null,
      rendered: [pending],
      splitLongTurns: true,
      oldHistory: null,
    });
    const held = heldPresentation({
      owner,
      identity,
      window: rebuilding,
      rows: [...gaps, ...pendingRows],
      rendered: [...rendered.slice(0, 3), streaming, pending],
    });
    expect(held?.rows.map((row) => row.key)).toEqual([...ids, "pending"]);
    expect(held?.rows[3]).toMatchObject({ kind: "hydrated", model: streaming });
    expect(visibleOrdinalRange(held?.rows ?? [], 0, 5)).toBeNull();
    expect(held?.demand).toBeNull();
    expect(
      heldPresentation({
        owner,
        identity,
        window: complete,
        rows: screen,
        rendered,
      }),
    ).toBeNull();
  });
  it("swaps insertions in order after the inserted body is ready", () => {
    const owner = {};
    rememberDrawnScreen({
      owner,
      identity,
      rows: screen,
      first: 0,
      last: 3,
      epoch: 1,
      atEnd: true,
    });
    const inserted = ["a", "x", "b", "c", "d"];
    const incoming = {
      ...windowOf({
        rowCount: 5,
        skeleton: inserted.map(skeletonEntry),
        spans: [span(0, ["a"]), span(2, ["b", "c", "d"])],
        skeletonComplete: true,
        invalidated: false,
      }),
      epoch: 2,
    };
    const rows = transcriptListRows({
      window: incoming,
      rendered,
      oldHistory: null,
      splitLongTurns: true,
    });
    const waiting = heldPresentation({
      owner,
      identity,
      window: incoming,
      rows,
      rendered,
    });
    expect(waiting?.demand).toEqual({ fromOrdinal: 1, toOrdinal: 5 });
    expect(waiting?.rows.map((row) => row.key)).toEqual(ids);
    const full = inserted.map(model);
    const ready = transcriptListRows({
      window: {
        ...incoming,
        spans: windowOf({
          rowCount: 5,
          skeleton: incoming.skeleton,
          spans: [span(0, inserted)],
          skeletonComplete: true,
          invalidated: false,
        }).spans,
      },
      rendered: full,
      oldHistory: null,
      splitLongTurns: true,
    });
    expect(ready.map((row) => row.key)).toEqual(inserted);
    expect(
      heldPresentation({
        owner,
        identity,
        window: incoming,
        rows: ready,
        rendered: full,
      }),
    ).toBeNull();
  });
  it("gives a shortened turn one range without mapping its removed parts to the same ordinal", () => {
    const owner = {};
    const parts = [
      "assistant:t:part:0",
      "assistant:t:part:1",
      "assistant:t:part:2",
    ];
    const original = windowOf({
      rowCount: 3,
      skeleton: parts.map(skeletonEntry),
      spans: [span(0, parts)],
      skeletonComplete: true,
      invalidated: false,
    });
    const old = transcriptListRows({
      window: original,
      rendered: parts.map(model),
      oldHistory: null,
      splitLongTurns: true,
    });
    rememberDrawnScreen({
      owner,
      identity,
      rows: old,
      first: 0,
      last: 2,
      epoch: 1,
      atEnd: true,
    });
    const remaining = parts.slice(0, 2);
    const incoming = {
      ...windowOf({
        rowCount: 2,
        skeleton: remaining.map(skeletonEntry),
        spans: [],
        skeletonComplete: true,
        invalidated: false,
      }),
      epoch: 2,
    };
    const rows = transcriptListRows({
      window: incoming,
      rendered: [],
      oldHistory: null,
      splitLongTurns: true,
    });
    const held = heldPresentation({
      owner,
      identity,
      window: incoming,
      rows,
      rendered: [],
    });
    expect(held?.rows.map((row) => row.key)).toEqual(remaining);
    expect(held?.rows.map((row) => row.ordinal)).toEqual([null, null]);
    expect(held?.demand).toEqual({ fromOrdinal: 0, toOrdinal: 2 });
  });
  it("does not carry a different session, a closed tile or a confirmed removal", () => {
    const owner = {};
    rememberDrawnScreen({
      owner,
      identity,
      rows: screen,
      first: 0,
      last: 3,
      epoch: 1,
      atEnd: true,
    });
    expect(
      heldPresentation({
        owner: {},
        identity,
        window: rebuilding,
        rows: gaps,
        rendered,
      }),
    ).toBeNull();
    expect(
      heldPresentation({
        owner,
        identity: { ...identity, chatId: "other" },
        window: rebuilding,
        rows: gaps,
        rendered,
      }),
    ).toBeNull();
    expect(
      heldPresentation({
        owner,
        identity,
        window: { ...complete, epoch: 3, rowCount: 3 },
        rows: screen.slice(0, 3),
        rendered: rendered.slice(0, 3),
      }),
    ).toBeNull();
    forgetDrawnScreens([identity.tileInstanceId]);
    expect(
      heldPresentation({
        owner,
        identity,
        window: rebuilding,
        rows: gaps,
        rendered,
      }),
    ).toBeNull();
  });
});
