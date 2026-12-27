import { describe, expect, it } from "vitest";
import {
  retireDrawnRows,
  showDrawnScreen,
  releaseHiddenScreens,
  screenFor,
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
  it.each([true, false])(
    "keeps the next piece and pending send without reviving older changes with the steer present %s",
    (present) => {
      const owner = {};
      const worker = (id: string) => ({
        ...model("worker-skills:" + id),
        persistentMessageId: null,
      });
      const before = [
        model("assistant:turn:part:0"),
        model("steer"),
        worker("steer"),
      ];
      const rows = transcriptListRows({
        window: null,
        rendered: before,
        oldHistory: null,
        splitLongTurns: true,
      });
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        first: 0,
        last: 2,
        epoch: 1,
        atEnd: true,
        tail: before[2],
      });
      const send = {
        ...model("pending"),
        role: "user" as const,
        persistentMessageId: null,
      };
      const held = heldPresentation({
        owner,
        identity,
        window: { ...rebuilding, unavailableRowIds: present ? [] : ["steer"] },
        rows: gaps,
        rendered: [
          worker("old"),
          before[0],
          ...(present ? [before[1]] : []),
          model("assistant:turn:part:1"),
          send,
        ],
      });
      expect(held?.rows.map((row) => row.key)).toEqual([
        "assistant:turn:part:0",
        ...(present ? ["steer"] : []),
        "assistant:turn:part:1",
        "pending",
      ]);
    },
  );

  it.each([true, false])(
    "keeps two steers ahead of a tall send with the prior body present %s",
    (prior) => {
      const owner = {};
      const send = {
        ...model("sent"),
        role: "user" as const,
        persistentMessageId: null,
      };
      const steer = {
        ...model("steer"),
        role: "user" as const,
        createdAt: send.createdAt + (prior ? 0 : 1),
      };
      const before = [model("pin"), ...ids.map(model), model("old"), send];
      const rows = transcriptListRows({
        window: null,
        rendered: before,
        oldHistory: null,
        splitLongTurns: true,
      });
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        pinned: ["pin"],
        first: 6,
        last: 6,
        epoch: 1,
        atEnd: true,
        tail: send,
      });
      const acknowledged = { ...send, persistentMessageId: send.id };
      const after = model("next");
      const held = heldPresentation({
        owner,
        identity,
        window: { ...rebuilding, unavailableRowIds: ["gone"] },
        rows: gaps,
        rendered: [
          model("pin"),
          { ...steer, id: "history", createdAt: 0 },
          ...(prior ? [model("old")] : []),
          steer,
          { ...steer, id: "second", createdAt: send.createdAt + 2 },
          { ...steer, id: "gone" },
          acknowledged,
          after,
        ],
      });
      expect(held?.rows.map((row) => row.key)).toEqual([
        "pin",
        "c",
        "d",
        "old",
        "steer",
        "second",
        "sent",
        "next",
      ]);
    },
  );

  it.each([true, false])(
    "keeps the steer before the saved send with preceding body present %s",
    (prior) => {
      const owner = {};
      const send = {
        ...model("sent"),
        role: "user" as const,
        persistentMessageId: null,
      };
      const old = [
        model("a"),
        send,
        { ...model("assistant:live"), persistentMessageId: null },
      ];
      const rows = transcriptListRows({
        window: null,
        rendered: old,
        oldHistory: null,
        splitLongTurns: true,
      });
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        first: 0,
        last: 2,
        epoch: 1,
        atEnd: true,
      });
      const order = ["a", "gap", "steer", "sent"];
      const window = windowOf({
        skeleton: order.map(skeletonEntry),
        rowCount: 4,
        spans: [...(prior ? [span(0, ["a"])] : []), span(2, order.slice(2))],
        skeletonComplete: true,
        invalidated: false,
      });
      const latest = [
        ...(prior ? [model("a")] : []),
        { ...send, persistentMessageId: "sent" },
        { ...send, id: "pending", statusLabel: "Sending", createdAt: 1001 },
        {
          ...model("steer"),
          role: "user" as const,
          createdAt: prior ? 1002 : 999,
          steerBadge: {
            status: "steered" as const,
            mode: "safe_point" as const,
          },
        },
      ];
      const projected = transcriptListRows({
        window,
        rendered: latest,
        oldHistory: null,
        splitLongTurns: true,
      });
      expect(projected.map((row) => row.key)).toEqual([...order, "pending"]);
      const held = heldPresentation({
        owner,
        identity,
        window,
        rendered: latest,
        rows: projected,
        height: 600,
      });
      expect(held?.rows.map((row) => row.key)).toEqual([
        "a",
        "steer",
        "sent",
        "pending",
      ]);
    },
  );

  it("keeps the leading marks on a refreshed send only while it stays first", () => {
    const owner = {};
    const send = {
      ...model("sent"),
      role: "user" as const,
      persistentMessageId: null,
    };
    const rows = transcriptListRows({
      window: null,
      rendered: [send, model("next")],
      splitLongTurns: true,
      oldHistory: null,
    });
    const heldStart = { opensDay: false, afterRunEnd: true };
    rememberDrawnScreen({
      owner,
      identity,
      rows,
      first: 0,
      last: 1,
      epoch: 1,
      atEnd: true,
      rowStart: () => heldStart,
    });
    const draw = (present: boolean) =>
      heldPresentation({
        owner,
        identity,
        window: rebuilding,
        rows: gaps,
        rendered: present
          ? [{ ...send, content: "changed" }, model("next")]
          : [model("next")],
      })?.rows[0];
    expect(draw(true)).toMatchObject({
      key: "sent",
      heldStart,
      model: { content: "changed" },
    });
    const next = draw(false);
    expect(next?.key).toBe("next");
    expect(next).not.toHaveProperty("heldStart");
  });

  it("reclaims a warm screen under pressure only after its last reader leaves", () => {
    const owner = {};
    const other = { ...identity, tileInstanceId: "other" };
    for (const tile of [identity, other]) {
      rememberDrawnScreen({
        owner,
        identity: tile,
        rows: screen,
        first: 0,
        last: 3,
        epoch: 1,
        atEnd: true,
      });
    }
    const leave = showDrawnScreen(owner, identity.tileInstanceId);
    const leaveAgain = showDrawnScreen(owner, identity.tileInstanceId);
    leave();
    releaseHiddenScreens(owner);
    expect(screenFor(owner, identity)?.rows).toHaveLength(4);
    expect(screenFor(owner, other)).toBeUndefined();
    leaveAgain();
    expect(screenFor(owner, identity)?.rows).toHaveLength(4);
    releaseHiddenScreens(owner);
    expect(screenFor(owner, identity)).toBeUndefined();
  });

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
  it("keeps a live turn when the unindexed tail splits after the saved bubbles", () => {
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
    const live = { ...model("new"), runState: "running" as const };
    const held = heldPresentation({
      owner,
      identity,
      window: { ...rebuilding, invalidated: true },
      rows: [...screen, ...gaps.slice(-1)],
      rendered: [...rendered, live],
    });
    expect(held?.rows.map((row) => row.key)).toEqual([...ids, "new"]);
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
  it.each([true, false])(
    "checks a screen of shorter replies after same-epoch replacement at end %s",
    (atEnd) => {
      const owner = {};
      const first = atEnd ? 3 : 0;
      rememberDrawnScreen({
        owner,
        identity,
        rows: screen,
        first,
        last: first,
        epoch: 1,
        atEnd,
        stream: {},
      });
      const incoming = { ...complete, screenStream: {}, staleSpans: [] };
      const rows = screen.map((row, index) =>
        index === first ? row : gaps[index],
      );
      const holding = heldPresentation({
        owner,
        identity,
        window: incoming,
        rows,
        rendered,
        height: 844,
      });
      expect(holding?.rows.map((row) => row.key)).toEqual(ids);
      expect(holding?.demand).toEqual({ fromOrdinal: 0, toOrdinal: 4 });
      expect(
        heldPresentation({
          owner,
          identity,
          window: incoming,
          rows: screen,
          rendered,
          height: 844,
        }),
      ).toBeNull();
    },
  );

  it("does not bring back a confirmed deletion or a cancelled pending message on a second reset", () => {
    const owner = {};
    const pending = { ...model("sending"), persistentMessageId: null };
    const last = transcriptListRows({
      window: null,
      rendered: [pending],
      oldHistory: null,
      splitLongTurns: true,
    });
    rememberDrawnScreen({
      owner,
      identity,
      rows: [...screen, ...last],
      first: 0,
      last: 4,
      epoch: 1,
      atEnd: true,
    });
    retireDrawnRows(owner, (id) => id === "b");
    const held = heldPresentation({
      owner,
      identity,
      window: rebuilding,
      rows: gaps,
      rendered: rendered.filter((m) => m.id !== "b"),
    });
    expect(held?.rows.map((row) => row.key)).toEqual(["a", "c", "d"]);
  });

  it("fills a 900 pixel viewport after one tall reply shrinks to a line", () => {
    const owner = {};
    const names = Array.from({ length: 36 }, (_, i) => "row-" + i);
    const bodies = names.map(model);
    const index = windowOf({
      skeleton: names.map(skeletonEntry),
      rowCount: names.length,
      spans: [span(0, names)],
      skeletonComplete: true,
      invalidated: false,
    });
    const all = transcriptListRows({
      window: index,
      rendered: bodies,
      oldHistory: null,
      splitLongTurns: true,
    });
    rememberDrawnScreen({
      owner,
      identity,
      rows: transcriptListRows({
        window: index,
        rendered: bodies.map((row) =>
          row === bodies.at(-1)
            ? { ...row, content: "a tall reply ".repeat(500) }
            : row,
        ),
        oldHistory: null,
        splitLongTurns: true,
      }),
      first: 35,
      last: 35,
      epoch: index.epoch,
      atEnd: true,
      stream: {},
    });
    const incoming = { ...index, screenStream: {}, staleSpans: [] };
    const holes = transcriptListRows({
      window: { ...index, spans: [] },
      rendered: [],
      oldHistory: null,
      splitLongTurns: true,
    });
    const holding = heldPresentation({
      owner,
      identity,
      window: incoming,
      rows: [...holes.slice(0, 22), ...all.slice(22)],
      rendered: bodies,
      height: 900,
    });
    expect(holding?.demand?.fromOrdinal).toBeLessThanOrEqual(13);
    expect(holding?.demand?.toOrdinal).toBe(36);
  });

  it.each([0, 440])(
    "does not substitute a pinned row at %i for the deleted reader anchor",
    (pin) => {
      const names = Array.from({ length: 550 }, (_, i) => "row-" + i);
      const bodies = names.map(model);
      const index = windowOf({
        skeleton: names.map(skeletonEntry),
        rowCount: names.length,
        spans: [span(0, names)],
        skeletonComplete: true,
        invalidated: false,
      });
      const rows = transcriptListRows({
        window: index,
        rendered: bodies,
        oldHistory: null,
        splitLongTurns: true,
      });
      const owner = {};
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        first: 490,
        last: 500,
        epoch: index.epoch,
        atEnd: false,
        stream: {},
        pinned: [names[pin]],
        tail: bodies.at(-1),
      });
      retireDrawnRows(owner, (id) => id === names[490]);
      const newIds = names.filter((id) => id !== names[490]);
      const incoming = windowOf({
        skeleton: newIds.map(skeletonEntry),
        rowCount: newIds.length,
        spans: [span(pin, newIds.slice(pin, pin + 32))],
        skeletonComplete: true,
        invalidated: false,
      });
      const available = bodies.slice(pin, pin + 32);
      const partial = transcriptListRows({
        window: incoming,
        rendered: available,
        oldHistory: null,
        splitLongTurns: true,
      });
      const held = heldPresentation({
        owner,
        identity,
        window: incoming,
        rows: partial,
        rendered: available,
        height: 900,
      });
      expect(held?.atStart).toBe(false);
      expect(held?.demand?.fromOrdinal).toBe(490);
      const near = bodies.slice(491, 523);
      const ready = windowOf({
        skeleton: incoming.skeleton,
        rowCount: newIds.length,
        spans: [span(490, newIds.slice(490, 522))],
        skeletonComplete: true,
        invalidated: false,
      });
      const filled = transcriptListRows({
        window: ready,
        rendered: near,
        oldHistory: null,
        splitLongTurns: true,
      });
      expect(
        heldPresentation({
          owner,
          identity,
          window: ready,
          rows: filled,
          rendered: near,
          height: 900,
        }),
      ).toBeNull();
    },
  );
});
