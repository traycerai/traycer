import type { StretchChat } from "@/lib/comm-graph/held-feed";
import { describe, expect, it } from "vitest";
import {
  openStretch,
  stretchChat,
  stretchIndexAt,
  stretchReads,
  stretchState,
  withChatsRetry,
  withDeletedBelow,
  withLiveRows,
  withPage,
  withReadFailed,
  withReadStarted,
  withRetry,
  type HeldStretch,
  type StretchEdge,
  type StretchPage,
  type StretchPlace,
  type StretchRead,
  type StretchRow,
  type StretchSide,
  type StretchView,
} from "@/lib/comm-graph/held-stretch";
import {
  at,
  live,
  page,
  paged,
} from "@/lib/comm-graph/__tests__/held-stretch-fixture";
import { mulberry32 } from "@/lib/soundtrack/__tests__/fakes";
import type { RandomSource } from "@/lib/soundtrack/scheduler";

type Purpose = StretchRead["purpose"];

const END: StretchEdge = { kind: "end" };

function more(capturedAt: number, eventId: string): StretchEdge {
  return { kind: "more", from: at(capturedAt, eventId) };
}

function view(change: Partial<StretchView>): StretchView {
  return {
    position: null,
    toward: null,
    behind: 0,
    ahead: 0,
    isKnownChat: (chatId) => chatId.startsWith("k"),
    ...change,
  };
}

/** A view short on both sides of anything these cases hold. */
const HUNGRY = view({ behind: 2_000, ahead: 900 });

function ids(stretch: HeldStretch): ReadonlyArray<string | undefined> {
  return stretch.rows.map((row) => row.eventId);
}

function purposes(
  stretch: HeldStretch,
  seen: StretchView,
): ReadonlyArray<Purpose> {
  return stretchReads(stretch, seen).map((read) => read.purpose);
}

interface Started {
  readonly stretch: HeldStretch;
  readonly read: StretchRead;
}

function startFor(
  stretch: HeldStretch,
  purpose: Purpose,
  seen: StretchView,
): Started {
  const read = stretchReads(stretch, seen).find(
    (offered) => offered.purpose === purpose,
  );
  if (read === undefined) throw new Error(`No ${purpose} read is offered`);
  return { stretch: withReadStarted(stretch, read), read };
}

function start(stretch: HeldStretch, purpose: Purpose): Started {
  return startFor(stretch, purpose, HUNGRY);
}

function land(started: Started, landed: StretchPage): HeldStretch {
  return withPage(started.stretch, started.read, landed, HUNGRY);
}

function take(
  stretch: HeldStretch,
  purpose: Purpose,
  landed: StretchPage,
): HeldStretch {
  return land(start(stretch, purpose), landed);
}

const B = paged("b", 20, 2);
const C = paged("c", 30, 3);
const D = paged("d", 40, 4);

/** Read back from the newest message as far as `b`. */
function heldFromB(): HeldStretch {
  return take(
    openStretch({ kind: "head" }),
    "older",
    page([B, C, D], at(20, "b"), 10),
  );
}

/** Read on from the first message as far as `c`. */
function heldUpToC(): HeldStretch {
  return take(
    openStretch({ kind: "first" }),
    "newer",
    page([B, C], at(30, "c"), 10),
  );
}

function seriesId(index: number): string {
  return `e${String(index).padStart(5, "0")}`;
}

function seriesPlace(index: number): StretchPlace {
  return at(index, seriesId(index));
}

/** Rows `from` to `to`, the latter left out, each at its own index. */
function series(from: number, to: number): ReadonlyArray<StretchRow> {
  return Array.from({ length: to - from }, (_, offset) =>
    paged(seriesId(from + offset), from + offset, from + offset + 1),
  );
}

function seriesLive(from: number, to: number): ReadonlyArray<StretchRow> {
  return series(from, to).map((row) => ({ ...row, peerEnd: undefined }));
}

function seriesIds(from: number, to: number): ReadonlyArray<string> {
  return Array.from({ length: to - from }, (_, offset) =>
    seriesId(from + offset),
  );
}

/** Near the old end of a full stretch, so the older side is read. */
const NEAR_OLDEST = view({
  position: seriesPlace(10),
  toward: "older",
  behind: 100,
});

/** As many rows as a stretch holds, from the first message to the newest. */
function full(): HeldStretch {
  return take(
    openStretch({ kind: "head" }),
    "older",
    page(series(0, 3_000), null, 5_000),
  );
}

describe("openStretch", () => {
  it("opens at the newest message and asks for older ones only", () => {
    const stretch = openStretch({ kind: "head" });

    expect(stretch.rows).toEqual([]);
    expect(stretch.older).toEqual({ kind: "more", from: null });
    expect(stretch.newer).toEqual(END);
    expect(stretchReads(stretch, view({}))).toEqual([
      {
        purpose: "older",
        direction: "before",
        cursor: null,
        includeCursor: false,
        maxRows: 500,
      },
    ]);
  });

  it("opens at the first message and asks for newer ones only", () => {
    const stretch = openStretch({ kind: "first" });

    expect(stretch.older).toEqual(END);
    expect(stretch.newer).toEqual({ kind: "more", from: null });
    expect(stretchReads(stretch, view({}))).toEqual([
      {
        purpose: "newer",
        direction: "after",
        cursor: null,
        includeCursor: false,
        maxRows: 500,
      },
    ]);
  });

  it("opens around a place and asks for both sides, the place with the older", () => {
    const stretch = openStretch({ kind: "around", place: at(30, "c") });

    expect(stretch.older).toEqual(more(30, "c"));
    expect(stretch.newer).toEqual(more(30, "c"));
    expect(stretchReads(stretch, view({}))).toEqual([
      {
        purpose: "older",
        direction: "before",
        cursor: at(30, "c"),
        includeCursor: true,
        maxRows: 500,
      },
    ]);
    expect(stretchReads(stretch, view({ ahead: 1 }))).toEqual([
      {
        purpose: "older",
        direction: "before",
        cursor: at(30, "c"),
        includeCursor: true,
        maxRows: 500,
      },
      {
        purpose: "newer",
        direction: "after",
        cursor: at(30, "c"),
        includeCursor: false,
        maxRows: 500,
      },
    ]);
  });

  it("gives the same rows whichever page of an around stretch lands first", () => {
    const opened = openStretch({ kind: "around", place: at(30, "c") });
    const older = start(opened, "older");
    const newer = start(older.stretch, "newer");
    const olderPage = page([B, C], at(20, "b"), 10);
    const newerPage = page([D], at(40, "d"), 10);

    const olderFirst = withPage(
      withPage(newer.stretch, older.read, olderPage, HUNGRY),
      newer.read,
      newerPage,
      HUNGRY,
    );
    const newerFirst = withPage(
      withPage(newer.stretch, newer.read, newerPage, HUNGRY),
      older.read,
      olderPage,
      HUNGRY,
    );

    for (const stretch of [olderFirst, newerFirst]) {
      expect(ids(stretch)).toEqual(["b", "c", "d"]);
      expect(stretch.older).toEqual(more(20, "b"));
      expect(stretch.newer).toEqual(more(40, "d"));
    }
  });

  it("needs the older side until the place has been read", () => {
    const opened = openStretch({ kind: "around", place: at(30, "c") });
    const newerIn = take(opened, "newer", page([D], at(40, "d"), 10));

    expect(purposes(newerIn, view({}))).toEqual(["older"]);
    expect(stretchState(newerIn, view({}))).toBe("loading");

    const bothIn = take(newerIn, "older", page([C], at(30, "c"), 10));
    expect(purposes(bothIn, view({}))).toEqual([]);
    expect(stretchState(bothIn, view({}))).toBe("ready");
  });
});

describe("stretchReads", () => {
  it("reads a side that holds less than the view needs of it", () => {
    const stretch = take(
      openStretch({ kind: "around", place: at(30, "c") }),
      "older",
      page([B, C], at(20, "b"), 10),
    );
    const both = take(stretch, "newer", page([D], at(40, "d"), 10));
    const onC = { position: at(30, "c") };

    expect(purposes(both, view({ ...onC, behind: 1, ahead: 1 }))).toEqual([]);
    expect(purposes(both, view({ ...onC, behind: 2, ahead: 1 }))).toEqual([
      "older",
    ]);
    expect(purposes(both, view({ ...onC, behind: 1, ahead: 2 }))).toEqual([
      "newer",
    ]);
  });

  it("goes on from where the last page got", () => {
    const stretch = heldFromB();

    expect(stretchReads(stretch, view({ behind: 9 }))).toEqual([
      {
        purpose: "older",
        direction: "before",
        cursor: at(20, "b"),
        includeCursor: false,
        maxRows: 500,
      },
    ]);
  });

  it("reads 250 past the need on the side the view moves toward", () => {
    const older = take(
      openStretch({ kind: "head" }),
      "older",
      page(series(0, 253), seriesPlace(0), 500),
    );
    const newer = take(
      openStretch({ kind: "first" }),
      "newer",
      page(series(0, 253), seriesPlace(252), 500),
    );
    const moving = (position: number, toward: StretchSide): StretchView =>
      view({
        position: seriesPlace(position),
        toward,
        behind: 2,
        ahead: 2,
      });

    expect(purposes(older, moving(252, "older"))).toEqual([]);
    expect(purposes(older, moving(251, "older"))).toEqual(["older"]);
    expect(purposes(newer, moving(0, "newer"))).toEqual([]);
    expect(purposes(newer, moving(1, "newer"))).toEqual(["newer"]);
  });

  it("reads ahead no further than a stretch can hold", () => {
    const held = take(
      openStretch({ kind: "head" }),
      "older",
      page(series(0, 3_000), seriesPlace(0), 5_000),
    );
    const onRow = (position: number): StretchView =>
      view({
        position: seriesPlace(position),
        toward: "older",
        behind: 2_700,
        ahead: 250,
      });

    expect(purposes(held, onRow(2_749))).toEqual([]);
    expect(purposes(held, onRow(2_748))).toEqual(["older"]);
  });

  it("offers nothing that is in flight, and offers a failed read again only after a retry", () => {
    const stretch = heldFromB();
    const wanting = view({ behind: 9 });
    const started = start(stretch, "older");

    expect(purposes(started.stretch, wanting)).toEqual([]);
    expect(withReadStarted(started.stretch, started.read)).toBe(
      started.stretch,
    );

    const failed = withReadFailed(started.stretch, started.read);
    expect(purposes(failed, wanting)).toEqual([]);
    expect(withReadStarted(failed, started.read)).toBe(failed);
    expect(withReadFailed(failed, started.read)).toBe(failed);

    const retried = withRetry(failed);
    expect(stretchReads(retried, wanting)).toEqual([started.read]);
    expect(withRetry(retried)).toBe(retried);
  });
});

describe("withPage", () => {
  it("changes nothing for a read that is not in flight", () => {
    const stretch = heldFromB();
    const started = start(stretch, "older");
    const landed = page([paged("a", 10, 1)], null, 10);

    expect(withPage(stretch, started.read, landed, HUNGRY)).toBe(stretch);
    expect(
      withPage(
        started.stretch,
        { ...started.read, cursor: at(30, "c") },
        landed,
        HUNGRY,
      ),
    ).toBe(started.stretch);
  });

  it("moves the edge and nothing else for an empty page", () => {
    const stretch = heldFromB();
    const moved = take(stretch, "older", page([], at(15, "x"), 10));

    expect(moved.older).toEqual(more(15, "x"));
    expect(moved.rows).toBe(stretch.rows);
  });

  it.each([
    ["at its own cursor", at(20, "b")],
    ["behind its cursor", at(25, "x")],
  ])("fails an older read that ends %s", (_, next) => {
    const stretch = heldFromB();
    const landed = take(stretch, "older", page([], next, 10));

    expect(landed.older).toBe(stretch.older);
    expect(landed.rows).toBe(stretch.rows);
    expect(stretchState(landed, view({ behind: 9 }))).toBe("failed");
  });

  it("fails a newer read that ends at its own cursor", () => {
    const stretch = heldUpToC();
    const landed = take(stretch, "newer", page([D], at(30, "c"), 10));

    expect(landed.newer).toBe(stretch.newer);
    expect(ids(landed)).toEqual(["b", "c"]);
    expect(stretchState(landed, view({ ahead: 9 }))).toBe("failed");
  });

  it("uses a page that ends at the cursor its read included", () => {
    const opened = openStretch({ kind: "around", place: at(30, "c") });
    const landed = take(opened, "older", page([C], at(30, "c"), 10));

    expect(ids(landed)).toEqual(["c"]);
    expect(landed.older).toEqual(more(30, "c"));
    expect(stretchReads(landed, view({ behind: 1 }))).toEqual([
      {
        purpose: "older",
        direction: "before",
        cursor: at(30, "c"),
        includeCursor: false,
        maxRows: 500,
      },
    ]);
  });

  it("fails an included-cursor read that goes the wrong way", () => {
    const opened = openStretch({ kind: "around", place: at(30, "c") });
    const landed = take(opened, "older", page([C], at(31, "c"), 10));

    expect(ids(landed)).toEqual([]);
    expect(stretchState(landed, view({}))).toBe("failed");
  });

  it("changes nothing when an around stretch's first page comes a second time", () => {
    const opened = openStretch({ kind: "around", place: at(30, "c") });
    const first = start(opened, "older");
    const landed = page([C], at(30, "c"), 10);
    const next = start(land(first, landed), "older");

    expect(withPage(next.stretch, first.read, landed, HUNGRY)).toBe(
      next.stretch,
    );
  });

  it.each([
    [89, ["e00003"], "failed"],
    [90, ["a", "e00003"], "loading"],
  ])(
    "reads at version %i against rows let go up to version 90",
    (readAt, first, state) => {
      const gone = [7, 90, 8].map((version, index) =>
        paged(seriesId(index), index, version),
      );
      const held = take(
        openStretch({ kind: "head" }),
        "older",
        page([...gone, ...series(3, 3_000)], null, 5_000),
      );
      const trimmed = withLiveRows(
        held,
        seriesLive(3_000, 3_003),
        view({ toward: "newer" }),
      );
      const nearOldest = view({ position: seriesPlace(3), behind: 9 });
      const started = startFor(trimmed, "older", nearOldest);
      const landed = withPage(
        started.stretch,
        started.read,
        page([paged("a", -1, 1)], at(-1, "a"), readAt),
        nearOldest,
      );

      expect(ids(landed).slice(0, first.length)).toEqual(first);
      expect(stretchState(landed, nearOldest)).toBe(state);
    },
  );

  it.each([
    [49, "failed"],
    [50, "loading"],
  ])(
    "reads at version %i against a live row dropped at version 50",
    (readAt, state) => {
      const dropped = withLiveRows(heldUpToC(), [live("x", 90, 50)], view({}));
      const landed = take(dropped, "newer", page([D], at(40, "d"), readAt));

      expect(stretchState(landed, view({ ahead: 9 }))).toBe(state);
    },
  );

  it("keeps deleted rows out of a page read before the deletion", () => {
    const stretch = withDeletedBelow(heldFromB(), 3);
    const landed = take(
      stretch,
      "older",
      page([paged("a", 10, 2), paged("aa", 15, 3)], null, 10),
    );

    expect(ids(landed)).toEqual(["aa", "c", "d"]);
  });

  it("ignores a page whose side was let go while it was on its way", () => {
    const held = take(
      openStretch({ kind: "head" }),
      "older",
      page(series(0, 3_000), seriesPlace(0), 5_000),
    );
    const started = startFor(held, "older", NEAR_OLDEST);
    const moved = withLiveRows(
      withLiveRows(started.stretch, [live("a", -5, 6_000)], view({})),
      seriesLive(3_000, 3_001),
      view({ toward: "newer" }),
    );
    const landed = withPage(
      moved,
      started.read,
      page([paged("b", -1, 1)], null, 0),
      HUNGRY,
    );

    expect(moved.older).toEqual({ kind: "more", from: seriesPlace(1) });
    expect(landed.rows).toBe(moved.rows);
    expect(landed.older).toBe(moved.older);
    expect(landed.newer).toBe(moved.newer);
    const reread = startFor(landed, "older", NEAR_OLDEST);
    expect(reread.read).toEqual({ ...started.read, cursor: seriesPlace(1) });
    // The row set aside for the old read went with it.
    const after = withPage(
      reread.stretch,
      reread.read,
      page([], at(-9, "a"), 6_000),
      NEAR_OLDEST,
    );
    expect(ids(after)[0]).toBe(seriesId(1));
  });
});

describe("live rows", () => {
  it("puts a row between the edges at its place", () => {
    const stretch = withLiveRows(heldFromB(), [live("x", 25, 20)], view({}));

    expect(ids(stretch)).toEqual(["b", "x", "c", "d"]);
  });

  it("counts an edge's own place as inside", () => {
    const moved = take(heldFromB(), "older", page([], at(15, "x"), 10));
    const stretch = withLiveRows(
      moved,
      [live("x", 15, 20), live("w", 15, 21)],
      view({}),
    );

    expect(ids(stretch)).toEqual(["x", "b", "c", "d"]);
  });

  it("drops a row older than the stretch when nothing reads that way", () => {
    const stretch = heldFromB();
    const dropped = withLiveRows(stretch, [live("a", 10, 20)], view({}));

    expect(dropped.rows).toBe(stretch.rows);
    expect(dropped.older).toBe(stretch.older);
    expect(dropped.newer).toBe(stretch.newer);
    expect(dropped).not.toBe(stretch);
    expect(withLiveRows(dropped, [live("aa", 11, 19)], view({}))).toBe(dropped);
  });

  it("takes rows beyond an edge that is the task's end", () => {
    const whole = take(heldFromB(), "older", page([], null, 10));
    const stretch = withLiveRows(
      whole,
      [live("z", 90, 20), live("a", 1, 21)],
      view({}),
    );

    expect(ids(stretch)).toEqual(["a", "b", "c", "d", "z"]);
  });

  it("holds rows beyond the edge being read until the page shows how far it got", () => {
    const started = start(heldFromB(), "older");
    const waiting = withLiveRows(
      started.stretch,
      [live("a", 10, 20), live("aa", 16, 21)],
      view({}),
    );

    expect(waiting.rows).toBe(started.stretch.rows);

    const landed = withPage(
      waiting,
      started.read,
      page([], at(15, "x"), 10),
      HUNGRY,
    );
    expect(ids(landed)).toEqual(["aa", "b", "c", "d"]);
    // The one left outside was dropped, so an older page must be as new as it.
    const stale = take(landed, "older", page([], at(5, "x"), 19));
    expect(stretchState(stale, view({ behind: 9 }))).toBe("failed");
  });

  it("drops the rows held for a read that failed", () => {
    const started = start(heldFromB(), "older");
    const waiting = withLiveRows(
      started.stretch,
      [live("a", 10, 20)],
      view({}),
    );
    const failed = withRetry(withReadFailed(waiting, started.read));
    const landed = take(failed, "older", page([], at(5, "x"), 20));

    expect(ids(landed)).toEqual(["b", "c", "d"]);
  });

  it("holds every row until the first page is in, even after a failed one", () => {
    const opened = openStretch({ kind: "head" });
    const early = withLiveRows(opened, [live("z", 90, 20)], view({}));
    const started = start(early, "older");
    const failed = withReadFailed(started.stretch, started.read);

    expect(early.rows).toBe(opened.rows);
    expect(failed.rows).toBe(opened.rows);
    const landed = take(withRetry(failed), "older", page([B], at(20, "b"), 10));
    expect(ids(landed)).toEqual(["b", "z"]);
  });

  it("keeps the page’s endpoint metadata and takes the live details once", () => {
    const stretch = heldFromB();
    const message = {
      ...live("c", 30, 3),
      messageText: "Arrived after the page was taken",
      originKind: "gui_message" as const,
      originRefId: "receipt-c",
    };
    const again = withLiveRows(stretch, [message], view({}));

    expect(ids(again)).toEqual(ids(stretch));
    expect(again.rows[1]).toEqual({
      ...message,
      peerEnd: C.peerEnd,
      detailsMissing: false,
    });
    expect(withLiveRows(again, [message], view({}))).toBe(again);
  });

  it("adds the page’s endpoint metadata to a set-aside or held live row", () => {
    const opened = openStretch({ kind: "head" });
    const setAside = take(
      withLiveRows(opened, [live("c", 30, 3)], view({})),
      "older",
      page([C], null, 10),
    );
    expect(setAside.rows).toHaveLength(1);
    expect(setAside.rows[0]).toEqual({ ...C, detailsMissing: false });

    const received = { ...from("new", 50, 20), messageText: "Live detail" };
    const asking = start(
      withLiveRows(heldFromB(), [received], view({})),
      "chats",
    );
    const copy = { ...paged("new", 50, 20), senderAgentId: "new" };
    const replaced = land(asking, page([copy], null, 30));
    expect(ids(replaced)).toEqual(["b", "c", "d", "new"]);
    expect(replaced.rows[3]).toEqual({
      ...copy,
      messageText: received.messageText,
      detailsMissing: false,
    });
  });

  it("asks for a new stretch for good once more than 3,000 rows wait", () => {
    const opened = openStretch({ kind: "around", place: at(30, "c") });
    const older = start(opened, "older");
    const newer = start(older.stretch, "newer");
    const failed = withReadFailed(newer.stretch, newer.read);
    const atLimit = withLiveRows(failed, seriesLive(0, 3_000), view({}));
    const repeated = withLiveRows(atLimit, seriesLive(0, 3_000), view({}));

    expect(repeated.restart).toBe(false);
    expect(repeated).toBe(atLimit);

    const over = withLiveRows(atLimit, seriesLive(3_000, 3_001), view({}));
    expect(over.restart).toBe(true);
    expect(stretchReads(over, HUNGRY)).toEqual([]);
    expect(withReadStarted(over, newer.read)).toBe(over);
    expect(withPage(over, older.read, page([C], null, 9_000), HUNGRY)).toBe(
      over,
    );
    expect(withReadFailed(over, older.read)).toBe(over);
    expect(withRetry(over)).toBe(over);
    expect(withLiveRows(over, [live("c", 30, 9_000)], HUNGRY)).toBe(over);
    expect(withDeletedBelow(over, 9_000)).toBe(over);
  });
});

describe("asking for a new stretch", () => {
  it("offers no read, though none was in flight", () => {
    const over = withLiveRows(
      openStretch({ kind: "head" }),
      seriesLive(0, 3_001),
      view({}),
    );

    expect(over.restart).toBe(true);
    expect(stretchReads(over, HUNGRY)).toEqual([]);
  });
});

describe("letting go past 3,000 rows", () => {
  it("lets go at the older end when the view moves newer", () => {
    const stretch = withLiveRows(
      full(),
      seriesLive(3_000, 3_001),
      view({ position: seriesPlace(1_000), toward: "newer" }),
    );

    expect(ids(stretch)).toEqual(seriesIds(1, 3_001));
    expect(stretch.older).toEqual({ kind: "more", from: seriesPlace(1) });
    expect(stretch.newer).toEqual(END);
  });

  it("lets go at the newer end when the view moves older", () => {
    const stretch = withLiveRows(
      full(),
      seriesLive(3_000, 3_001),
      view({ position: seriesPlace(2_000), toward: "older" }),
    );

    expect(ids(stretch)).toEqual(seriesIds(0, 3_000));
    expect(stretch.older).toEqual(END);
    expect(stretch.newer).toEqual({ kind: "more", from: seriesPlace(2_999) });
  });

  it.each([
    [2_000, 1],
    [1_000, 0],
  ])(
    "with the view still at row %i, lets go where more is spare",
    (position, first) => {
      const stretch = withLiveRows(
        full(),
        seriesLive(3_000, 3_001),
        view({ position: seriesPlace(position) }),
      );

      expect(ids(stretch)).toEqual(seriesIds(first, first + 3_000));
    },
  );

  it.each([
    ["newer" as const, { position: seriesPlace(3), behind: 2 }, 1],
    ["older" as const, { position: seriesPlace(2_999), ahead: 2 }, 2],
  ])(
    "takes the rest from the other end when the one away from %s runs out",
    (toward, need, first) => {
      const stretch = withLiveRows(
        full(),
        seriesLive(3_000, 3_003),
        view({ toward, ...need }),
      );

      expect(ids(stretch)).toEqual(seriesIds(first, first + 3_000));
      expect(stretch.older).toEqual({
        kind: "more",
        from: seriesPlace(first),
      });
      expect(stretch.newer).toEqual({
        kind: "more",
        from: seriesPlace(first + 2_999),
      });
    },
  );

  it("keeps the rows array when the row taken in is the one let go", () => {
    const held = full();
    const stretch = withLiveRows(
      held,
      seriesLive(3_000, 3_001),
      view({ position: seriesPlace(2_000), toward: "older" }),
    );

    expect(stretch.newer).toEqual({ kind: "more", from: seriesPlace(2_999) });
    expect(stretch.rows).toBe(held.rows);
  });

  it("reads the same rows again, without a gap", () => {
    const moved = withLiveRows(
      full(),
      seriesLive(3_000, 3_002),
      view({ position: seriesPlace(1_000), toward: "newer" }),
    );
    const started = startFor(moved, "older", NEAR_OLDEST);
    const back = withPage(
      started.stretch,
      started.read,
      page(series(0, 2), null, 5_000),
      view({ position: seriesPlace(1_000), toward: "older" }),
    );

    expect(ids(back)).toEqual(seriesIds(0, 3_000));
    expect(back.older).toEqual(END);
    expect(back.newer).toEqual({ kind: "more", from: seriesPlace(2_999) });
  });
});

describe("withDeletedBelow", () => {
  it("drops lower rows, held or waiting, and keeps them out", () => {
    const started = start(heldFromB(), "older");
    const waiting = withLiveRows(
      started.stretch,
      [live("a", 10, 2), live("aa", 11, 3)],
      view({}),
    );
    const deleted = withDeletedBelow(waiting, 3);

    expect(ids(deleted)).toEqual(["c", "d"]);
    const landed = withPage(
      withLiveRows(deleted, [live("x", 35, 2)], view({})),
      started.read,
      page([], null, 10),
      HUNGRY,
    );
    expect(ids(landed)).toEqual(["aa", "c", "d"]);
  });

  it("no longer counts a deleted row among those waiting", () => {
    const opened = openStretch({ kind: "head" });
    const atLimit = withLiveRows(opened, seriesLive(0, 3_000), view({}));
    const deleted = withDeletedBelow(atLimit, 2);
    const stretch = withLiveRows(deleted, seriesLive(3_000, 3_001), view({}));

    expect(stretch.restart).toBe(false);
  });

  it("never goes back, and keeps the rows array when no row goes", () => {
    const stretch = heldFromB();
    const deleted = withDeletedBelow(stretch, 2);

    expect(deleted.rows).toBe(stretch.rows);
    expect(withDeletedBelow(deleted, 2)).toBe(deleted);
    expect(withDeletedBelow(deleted, 1)).toBe(deleted);
  });
});

describe("places", () => {
  it("orders a tie in time by plain string order", () => {
    const stretch = take(
      openStretch({ kind: "head" }),
      "older",
      page([paged("B", 10, 1)], null, 10),
    );
    const tied = withLiveRows(
      stretch,
      [live("a", 10, 2), live("A", 10, 3)],
      view({}),
    );

    expect(ids(tied)).toEqual(["A", "B", "a"]);
    expect(stretchIndexAt(tied, at(10, "Z"))).toBe(1);
  });

  it("finds the last row at or before a place", () => {
    const stretch = heldFromB();

    expect(stretchIndexAt(stretch, at(10, "a"))).toBe(-1);
    expect(stretchIndexAt(stretch, at(30, "c"))).toBe(1);
    expect(stretchIndexAt(stretch, at(35, "x"))).toBe(1);
    expect(stretchIndexAt(stretch, at(90, "z"))).toBe(2);
  });
});

describe("stretchState", () => {
  it("is ready with the need held on both sides", () => {
    const stretch = heldFromB();

    expect(stretchState(stretch, view({ behind: 2 }))).toBe("ready");
    expect(stretchState(stretch, view({ behind: 3 }))).toBe("loading");
  });

  it("is loading when live before the first page", () => {
    expect(stretchState(openStretch({ kind: "head" }), view({}))).toBe(
      "loading",
    );
  });

  it("is outside beyond either edge, even with the need met", () => {
    expect(stretchState(heldFromB(), view({ position: at(19, "z") }))).toBe(
      "outside",
    );
    expect(stretchState(heldUpToC(), view({ position: at(31, "a") }))).toBe(
      "outside",
    );
  });

  it("is not outside an edge nothing has been read from", () => {
    const opened = openStretch({ kind: "head" });

    expect(stretchState(opened, view({ position: at(1, "a") }))).toBe(
      "loading",
    );
  });

  it("is ready when only a side it does not need has failed", () => {
    const started = start(heldFromB(), "older");
    const failed = withReadFailed(started.stretch, started.read);

    expect(stretchState(failed, view({ behind: 2 }))).toBe("ready");
    expect(stretchState(failed, view({ behind: 3 }))).toBe("failed");
  });

  it("is loading while the side it still needs has not failed", () => {
    const held = take(
      take(
        openStretch({ kind: "around", place: at(30, "c") }),
        "older",
        page([B, C], at(20, "b"), 10),
      ),
      "newer",
      page([D], at(40, "d"), 10),
    );
    const older = start(held, "older");
    const failed = withReadFailed(older.stretch, older.read);
    const onC = view({ position: at(30, "c"), behind: 1, ahead: 2 });

    expect(stretchState(failed, onC)).toBe("loading");
  });

  it("counts the rows before and after a position whose own row was deleted", () => {
    const held = take(
      openStretch({ kind: "head" }),
      "older",
      page(
        [paged("a", 10, 5), paged("b", 20, 1), paged("c", 30, 6)],
        at(10, "a"),
        10,
      ),
    );
    const deleted = withDeletedBelow(held, 2);
    const onB = view({ position: at(20, "b"), behind: 1, ahead: 1 });

    expect(ids(deleted)).toEqual(["a", "c"]);
    expect(stretchState(deleted, onB)).toBe("ready");
    expect(stretchReads(deleted, onB)).toEqual([]);
  });
});

function card(
  taskId: string,
  chatId: string,
  parentChatId: string | null,
): StretchChat {
  return {
    result: "card",
    taskId,
    chatId,
    parentChatId,
    named: true,
    title: null,
    tenantKind: "chat",
    kind: null,
    ownerUserId: "user",
    hostId: "host-a",
    harnessId: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };
}

function unknown(
  taskId: string | null,
  chatId: string,
  named: boolean,
): StretchChat {
  return { result: "unknown", taskId, chatId, named };
}

/** A live row from a sender of its own name, which the caller does not know. */
function from(
  senderAgentId: string,
  capturedAt: number,
  ingestVersion: number,
): StretchRow {
  return {
    ...live(senderAgentId, capturedAt, ingestVersion),
    senderAgentId,
  };
}

describe("chats reads", () => {
  it("asks from the oldest live row that names an unknown chat or another task", () => {
    const stretch = withLiveRows(
      heldFromB(),
      [
        live("known", 50, 20),
        from("new", 70, 21),
        { ...live("peer", 60, 22), peerEpicId: "other" },
      ],
      view({}),
    );

    expect(stretchReads(stretch, view({}))).toEqual([
      {
        purpose: "chats",
        direction: "after",
        cursor: at(60, "peer"),
        includeCursor: true,
        maxRows: 500,
      },
    ]);
  });

  it("asks about a row whose receiver it does not know", () => {
    const stretch = withLiveRows(
      heldFromB(),
      [{ ...live("x", 50, 20), receiverAgentId: "new" }],
      view({}),
    );

    expect(purposes(stretch, view({}))).toEqual(["chats"]);
  });

  it("does not ask for a row a page brought, or a chat with a held entry", () => {
    const named = { ...paged("p", 35, 5), senderAgentId: "new" };
    const seen = unknown("task", "seen", false);
    const landed = take(heldFromB(), "older", {
      ...page([named], at(10, "a"), 10),
    });
    const held = take(landed, "older", {
      ...page([{ ...paged("q", 9, 6), senderAgentId: "seen" }], at(5, "a"), 10),
      chats: [seen],
    });

    expect(purposes(held, view({}))).toEqual([]);
    const again = withLiveRows(held, [from("seen", 50, 20)], view({}));
    expect(purposes(again, view({}))).toEqual([]);
  });

  it("never asks again about a row the page's range covered", () => {
    const asking = start(
      withLiveRows(
        heldFromB(),
        [from("one", 50, 20), from("two", 60, 40)],
        view({}),
      ),
      "chats",
    );
    const during = withLiveRows(
      asking.stretch,
      [from("older-version", 55, 25), from("newer-version", 65, 31)],
      view({}),
    );
    const landed = land(asking, page([], at(90, "z"), 30));
    const overtaken = withPage(
      during,
      asking.read,
      page([], at(90, "z"), 30),
      HUNGRY,
    );

    expect(purposes(landed, view({}))).toEqual([]);
    expect(overtaken.older).toBe(during.older);
    expect(overtaken.newer).toBe(during.newer);
    expect(stretchReads(overtaken, view({}))).toEqual([
      { ...asking.read, cursor: at(65, "newer-version") },
    ]);
  });

  it("still counts an earlier read's rows as asked after a later one", () => {
    const first = start(
      withLiveRows(heldFromB(), [from("one", 50, 20)], view({})),
      "chats",
    );
    const second = start(
      withLiveRows(
        land(first, page([], null, 30)),
        [from("two", 60, 40)],
        view({}),
      ),
      "chats",
    );

    expect(purposes(land(second, page([], null, 50)), view({}))).toEqual([]);
  });

  it("brings in no row past a newer edge that has more beyond it", () => {
    const asking = start(
      withLiveRows(heldUpToC(), [from("one", 25, 20)], view({})),
      "chats",
    );
    const copy = { ...paged("one", 25, 20), senderAgentId: "one" };
    const landed = land(asking, page([copy, D], null, 30));

    expect(ids(landed)).toEqual(["b", "one", "c"]);
  });

  it("asks about a row that was set aside while a chats read was on its way", () => {
    const asking = start(
      withLiveRows(heldUpToC(), [from("one", 25, 20)], view({})),
      "chats",
    );
    const reading = start(asking.stretch, "newer");
    const waiting = withLiveRows(
      reading.stretch,
      [from("two", 50, 21)],
      view({}),
    );
    const answered = withPage(waiting, asking.read, page([], null, 30), HUNGRY);
    const landed = withPage(
      answered,
      reading.read,
      page([], at(60, "z"), 10),
      HUNGRY,
    );

    expect(ids(landed)).toEqual(["b", "one", "c", "two"]);
    expect(stretchReads(landed, view({}))).toEqual([
      { ...asking.read, cursor: at(50, "two") },
    ]);
  });

  it("uses a chats page that ends at its own cursor, and asks next past it", () => {
    const asking = start(
      withLiveRows(
        heldFromB(),
        [from("one", 50, 20), from("two", 60, 21)],
        view({}),
      ),
      "chats",
    );
    const landed = land(asking, page([], at(50, "one"), 30));

    expect(stretchReads(landed, view({}))).toEqual([
      { ...asking.read, cursor: at(60, "two") },
    ]);
  });

  it("fails a chats page that does not get on, without failing the stretch", () => {
    const asking = start(
      withLiveRows(heldFromB(), [from("one", 50, 20)], view({})),
      "chats",
    );
    const landed = land(asking, page([], at(49, "z"), 30));

    expect(purposes(landed, view({}))).toEqual([]);
    expect(stretchState(landed, view({}))).toBe("ready");
    expect(stretchReads(withRetry(landed), view({}))).toEqual([asking.read]);
  });
});

describe("chat entries", () => {
  it("keeps a named chat and its parents, and lets them go with the row", () => {
    const child = card("task", "child", "parent");
    const parent = card("task", "parent", "grandparent");
    const grandparent = card("task", "grandparent", null);
    const landed = take(openStretch({ kind: "head" }), "older", {
      ...page([{ ...paged("a", 10, 1), receiverAgentId: "child" }], null, 10),
      chats: [child, parent, grandparent, card("task", "stranger", null)],
    });

    expect(stretchChat(landed, "task", "child")).toBe(child);
    expect(stretchChat(landed, "task", "parent")).toBe(parent);
    expect(stretchChat(landed, "task", "grandparent")).toBe(grandparent);
    expect(stretchChat(landed, "task", "stranger")).toBeNull();

    const deleted = withDeletedBelow(landed, 2);
    expect(stretchChat(deleted, "task", "child")).toBeNull();
    expect(stretchChat(deleted, "task", "grandparent")).toBeNull();
  });

  it("forgets the entry of a row it lets go", () => {
    const [first, ...rest] = series(0, 3_000);
    const held = take(openStretch({ kind: "head" }), "older", {
      ...page([{ ...first, senderAgentId: "gone" }, ...rest], null, 5_000),
      chats: [card("task", "gone", null)],
    });
    const moved = withLiveRows(
      held,
      seriesLive(3_000, 3_001),
      view({ toward: "newer" }),
    );

    expect(stretchChat(held, "task", "gone")).not.toBeNull();
    expect(stretchChat(moved, "task", "gone")).toBeNull();
  });

  it.each(["sender" as const, "receiver" as const])(
    "looks for the %s in the other task when the row puts that end there",
    (peerEnd) => {
      const own = peerEnd === "sender" ? "receiver" : "sender";
      const row: StretchRow = {
        ...paged("a", 10, 1),
        senderAgentId: "sender",
        receiverAgentId: "receiver",
        peerEpicId: "other",
        peerEnd,
      };
      const landed = take(openStretch({ kind: "head" }), "older", {
        ...page([row], null, 10),
        chats: ["task", "other"].flatMap((taskId) => [
          card(taskId, "sender", null),
          card(taskId, "receiver", null),
        ]),
      });

      expect(stretchChat(landed, "other", peerEnd)).not.toBeNull();
      expect(stretchChat(landed, "task", own)).not.toBeNull();
      expect(stretchChat(landed, "task", peerEnd)).toBeNull();
      expect(stretchChat(landed, "other", own)).toBeNull();
    },
  );

  it("keeps an entry whose task its row did not settle", () => {
    const entry = unknown(null, "far", false);
    const landed = take(openStretch({ kind: "head" }), "older", {
      ...page(
        [{ ...paged("a", 10, 1), senderAgentId: "far", peerEpicId: "other" }],
        null,
        10,
      ),
      chats: [entry],
    });

    expect(stretchChat(landed, null, "far")).toBe(entry);
  });

  it.each([
    [9, false],
    [10, true],
  ])(
    "against an entry read at 10, takes one read at %i: %s",
    (readAt, isTaken) => {
      const row = { ...paged("b", 20, 2), senderAgentId: "new" };
      const first = unknown("task", "new", false);
      const second = unknown("task", "new", true);
      const held = take(openStretch({ kind: "head" }), "older", {
        ...page([row], at(20, "b"), 10),
        chats: [first],
      });
      const landed = take(held, "older", {
        ...page([], at(10, "a"), readAt),
        chats: [second],
      });

      expect(stretchChat(landed, "task", "new")).toBe(isTaken ? second : first);
    },
  );
});

/* The model check: a small cloud and live feed beside the store. */

/** Oldest first; the plain order, written apart from the module's own. */
function order(a: StretchPlace, b: StretchPlace): number {
  if (a.capturedAt !== b.capturedAt) return a.capturedAt - b.capturedAt;
  if (a.eventId === b.eventId) return 0;
  return a.eventId < b.eventId ? -1 : 1;
}

interface Event {
  readonly place: StretchPlace;
  readonly row: StretchRow;
}

function below(random: RandomSource, limit: number): number {
  return Math.floor(random() * limit);
}

/** A few rows are uploaded very late, and more of them a little late. */
function lateness(random: RandomSource, size: number): number {
  const draw = random();
  if (draw < 0.2) return below(random, size);
  return draw < 0.6 ? below(random, 100) : 0;
}

function makeFeed(random: RandomSource, size: number): ReadonlyArray<Event> {
  return Array.from({ length: size }, (_, index) => {
    const lateBy = lateness(random, size);
    const aheadBy = random() < 0.15 ? 40 : 0;
    // Every other time is shared by two rows.
    const capturedAt = Math.floor(index / 2) * 2 - lateBy + aheadBy;
    const eventId = `${"AbCd".charAt(below(random, 4))}${index}`;
    const row: StretchRow = {
      ...live(eventId, capturedAt, index + 1),
      senderAgentId: random() < 0.15 ? `new-${below(random, 40)}` : "k-sender",
      peerEpicId: random() < 0.02 ? "other" : null,
    };
    return { place: at(capturedAt, eventId), row };
  });
}

interface Pending {
  readonly read: StretchRead;
  readonly heldAtStart: ReadonlySet<string>;
  answer: StretchPage | null;
  readonly isStale: boolean;
}

interface Tally {
  steps: number;
  letGo: number;
  readAgain: number;
  refusedStale: number;
  lateBetween: number;
  slotted: number;
  chatsCovered: number;
  chatsMissed: number;
  movedUnder: number;
}

interface Size {
  readonly events: number;
  /** Events the cloud holds when the schedule opens. */
  readonly uploaded: number;
  readonly steps: number;
  /** The most rows one page of this cloud brings. */
  readonly pageRows: number;
  /** The most reads it may take to finish. */
  readonly lastReads: number;
  readonly behind: ReadonlyArray<number>;
  readonly ahead: ReadonlyArray<number>;
  readonly uploadBatch: number;
}

function idOf(row: StretchRow): string {
  return row.eventId;
}

/** A place just short of the cursor in the read's direction, holding no row. */
function justPast(read: StretchRead, first: StretchPlace): StretchPlace {
  const { cursor, direction } = read;
  if (cursor === null) {
    const step = direction === "before" ? 1 : -1;
    return at(first.capturedAt + step, "");
  }
  const id = cursor.eventId;
  if (direction === "after") return at(cursor.capturedAt, `${id}\u0001`);
  const last = String.fromCharCode(id.charCodeAt(id.length - 1) - 1);
  return at(cursor.capturedAt, `${id.slice(0, -1)}${last}\uffff`);
}

class Schedule {
  private readonly random: RandomSource;
  private readonly feed: ReadonlyArray<Event>;
  private readonly sorted: ReadonlyArray<Event>;
  private readonly opening: StretchPlace | null;
  private stretch: HeldStretch;
  private seen: StretchView;
  private uploaded: number;
  private delivered: number;
  private deletedBelow = 0;
  private step = 0;
  private hasPage = false;
  private hasStale = false;
  private readonly inFlight = new Map<Purpose, Pending>();
  private readonly failed = new Set<Purpose>();
  /** Every event the live feed delivered or a used page put in the stretch. */
  private readonly known = new Set<string>();
  private readonly asked = new Set<string>();
  private readonly gone = new Set<string>();
  /** What the last full check of the rows looked at. */
  private verified: ReadonlyArray<HeldStretch | number> = [];
  /** Delivered rows the stretch may be keeping aside. */
  private readonly aside = new Set<string>();

  constructor(
    private readonly seed: number,
    private readonly size: Size,
    private readonly tally: Tally,
  ) {
    this.random = mulberry32(seed);
    this.feed = makeFeed(this.random, size.events);
    this.sorted = [...this.feed].sort((a, b) => order(a.place, b.place));
    this.uploaded = size.uploaded;
    this.delivered = this.uploaded;
    const kind = (["head", "first", "around"] as const)[seed % 3];
    const place = this.feed[below(this.random, this.uploaded)].place;
    this.opening = kind === "around" ? place : null;
    this.stretch = openStretch(kind === "around" ? { kind, place } : { kind });
    this.seen = this.nextView();
  }

  run(): void {
    while (this.step < this.size.steps) {
      this.step += 1;
      this.act(this.random());
      this.verify();
    }
    this.drain();
    this.tally.steps += this.step;
  }

  private act(draw: number): void {
    if (draw < 0.18) this.upload();
    else if (draw < 0.5) this.deliverSome();
    else if (draw < 0.74) this.startRead();
    else if (draw < 0.9) this.landOne();
    else if (draw < 0.93) this.failOne();
    else if (draw < 0.97) this.retry();
    else if (draw < 0.98) this.remove();
    else this.seen = this.nextView();
  }

  private check(holds: boolean, what: string): void {
    if (!holds) {
      expect.fail(`seed ${this.seed}, step ${this.step}: ${what}`);
    }
  }

  private nextView(): StretchView {
    const { behind, ahead } = this.size;
    const isLive = this.random() < 0.3;
    return view({
      position: isLive
        ? null
        : this.feed[below(this.random, this.uploaded)].place,
      toward: (["older", "newer", null] as const)[below(this.random, 3)],
      behind: behind[below(this.random, behind.length)],
      ahead: ahead[below(this.random, ahead.length)],
    });
  }

  private upload(): void {
    this.uploaded = Math.min(
      this.feed.length,
      this.uploaded + 1 + below(this.random, this.size.uploadBatch),
    );
  }

  private remove(): void {
    this.deletedBelow = Math.min(
      this.uploaded,
      this.deletedBelow + 1 + below(this.random, 12),
    );
    this.apply(withDeletedBelow(this.stretch, this.deletedBelow));
  }

  private retry(): void {
    this.failed.clear();
    this.apply(withRetry(this.stretch));
  }

  private apply(next: HeldStretch): void {
    const before = this.stretch.rows;
    this.stretch = next;
    if (next.rows === before) return;
    for (const row of next.rows) {
      if (this.aside.delete(row.eventId) && row.peerEnd === undefined) {
        this.tally.slotted += 1;
      }
    }
    const isSame =
      next.rows.length === before.length &&
      next.rows.every((row, index) => row === before[index]);
    this.check(!isSame, "rows are a new array with the same content");
    const had = new Set(before.map(idOf));
    const isReadAgain = next.rows.some(
      (row) => !had.has(row.eventId) && this.gone.has(row.eventId),
    );
    if (isReadAgain) this.tally.readAgain += 1;
    const held = new Set(next.rows.map(idOf));
    const lost = before.filter(
      (row) => row.ingestVersion >= this.deletedBelow && !held.has(row.eventId),
    );
    for (const row of lost) this.gone.add(row.eventId);
    if (lost.length > 0) this.tally.letGo += 1;
  }

  private deliverSome(): void {
    this.deliver(1 + below(this.random, this.size.uploadBatch));
  }

  private deliver(most: number): void {
    const count = Math.min(this.uploaded - this.delivered, most);
    const batch = this.feed
      .slice(this.delivered, this.delivered + count)
      .map((event) => ({ ...event.row }));
    this.delivered += count;
    for (let index = batch.length - 1; index > 0; index -= 1) {
      const other = below(this.random, index + 1);
      [batch[index], batch[other]] = [batch[other], batch[index]];
    }
    for (const row of batch) this.known.add(idOf(row));
    const before = new Set(this.stretch.rows);
    this.apply(withLiveRows(this.stretch, batch, this.seen));
    this.noteAside(batch);
    const { rows } = this.stretch;
    const isLate = rows.some(
      (row, index) => index > 0 && index < rows.length - 1 && !before.has(row),
    );
    if (isLate) this.tally.lateBetween += 1;
  }

  /** Rows not taken in that are still waiting for a page to reach them. */
  private noteAside(batch: ReadonlyArray<StretchRow>): void {
    const held = new Set(this.stretch.rows.map(idOf));
    for (const row of batch) {
      const place = at(row.timestamp, row.eventId);
      const isAwaited = !this.hasPage || this.isBeingRead(place);
      if (!held.has(row.eventId) && isAwaited) this.aside.add(row.eventId);
    }
  }

  private isBeingRead(place: StretchPlace): boolean {
    const { older, newer } = this.stretch;
    const isOlder =
      this.inFlight.has("older") &&
      older.kind === "more" &&
      older.from !== null &&
      order(place, older.from) < 0;
    const isNewer =
      this.inFlight.has("newer") &&
      newer.kind === "more" &&
      newer.from !== null &&
      order(place, newer.from) > 0;
    return isOlder || isNewer;
  }

  private offered(): ReadonlyArray<StretchRead> {
    const reads = stretchReads(this.stretch, this.seen);
    for (const read of reads) {
      const { purpose } = read;
      this.check(!this.inFlight.has(purpose), `${purpose} is in flight`);
      this.check(!this.failed.has(purpose), `${purpose} has failed`);
      this.checkNotAsked(read);
    }
    return reads;
  }

  private checkNotAsked(read: StretchRead): void {
    if (read.purpose !== "chats" || read.cursor === null) return;
    const { eventId } = read.cursor;
    this.check(!this.asked.has(eventId), `${eventId} is asked about again`);
  }

  private startRead(): void {
    const reads = this.offered();
    if (reads.length === 0) return;
    this.begin(reads[below(this.random, reads.length)]);
    // The reader turns elsewhere while the page is on its way.
    if (this.random() < 0.3) this.seen = this.nextView();
    // What the cloud gets now is in no page already answered.
    if (this.random() < 0.9) {
      this.upload();
      this.deliver(this.uploaded - this.delivered);
    }
  }

  private begin(read: StretchRead): void {
    const staleAt = this.staleVersion(read.purpose);
    const isStale = staleAt !== null && this.random() < 0.5;
    this.hasStale = this.hasStale || isStale;
    const pending: Pending = {
      read,
      heldAtStart: new Set(this.stretch.rows.map(idOf)),
      answer: isStale ? this.answer(read, staleAt) : null,
      isStale,
    };
    if (!isStale && this.random() < 0.8) {
      pending.answer = this.answer(read, this.uploaded);
    }
    this.inFlight.set(read.purpose, pending);
    this.apply(withReadStarted(this.stretch, read));
  }

  /**
   * A version below a row already dropped on the read's side, or `null` when
   * there is none to make a stale page from.
   */
  private staleVersion(purpose: Purpose): number | null {
    if (purpose === "chats" || this.hasStale || !this.hasPage) return null;
    const edge = this.stretch[purpose];
    if (edge.kind === "end" || edge.from === null) return null;
    const { from: edgeAt } = edge;
    const sign = purpose === "older" ? -1 : 1;
    const dropped = this.sorted
      .filter(
        (event) =>
          this.known.has(event.place.eventId) &&
          event.row.ingestVersion >= this.deletedBelow &&
          order(event.place, edgeAt) * sign > 0,
      )
      .map((event) => event.row.ingestVersion);
    return dropped.length === 0 ? null : Math.max(...dropped) - 1;
  }

  private answer(read: StretchRead, readAt: number): StretchPage {
    const sign = read.direction === "after" ? 1 : -1;
    const left = this.sorted.filter((event) => {
      const { ingestVersion } = event.row;
      if (ingestVersion < this.deletedBelow || ingestVersion > readAt) {
        return false;
      }
      if (read.cursor === null) return true;
      const step = order(event.place, read.cursor) * sign;
      return read.includeCursor ? step >= 0 : step > 0;
    });
    if (read.direction === "before") left.reverse();
    const length = this.pageLength(read, left);
    const taken = left.slice(0, length);
    const rows = taken.map((event) => ({ ...event.row, peerEnd: null }));
    if (read.direction === "before") rows.reverse();
    return {
      taskId: "task",
      rows,
      next: this.reached(read, left, length),
      readAt,
      chats: rows.flatMap((row) => this.entries(row)),
    };
  }

  private pageLength(read: StretchRead, left: ReadonlyArray<Event>): number {
    const draw = this.random();
    if (draw < 0.08) return 0;
    const isAtCursor =
      read.includeCursor &&
      read.cursor !== null &&
      left.length > 0 &&
      order(left[0].place, read.cursor) === 0;
    if (draw < 0.16 && read.includeCursor) return isAtCursor ? 1 : 0;
    return 1 + below(this.random, Math.min(read.maxRows, this.size.pageRows));
  }

  private reached(
    read: StretchRead,
    left: ReadonlyArray<Event>,
    length: number,
  ): StretchPlace | null {
    if (length >= left.length) return null;
    if (length > 0) return left[length - 1].place;
    if (read.includeCursor) return read.cursor;
    return justPast(read, left[0].place);
  }

  private entries(row: StretchRow): ReadonlyArray<StretchChat> {
    const { senderAgentId } = row;
    if (senderAgentId === null || senderAgentId.startsWith("k")) return [];
    return this.random() < 0.5
      ? [card("task", senderAgentId, null)]
      : [unknown("task", senderAgentId, false)];
  }

  private pickPending(): Pending | null {
    const all = [...this.inFlight.values()];
    return all.length === 0 ? null : all[below(this.random, all.length)];
  }

  private failOne(): void {
    const pending = this.pickPending();
    if (pending === null) return;
    this.inFlight.delete(pending.read.purpose);
    this.failed.add(pending.read.purpose);
    this.apply(withReadFailed(this.stretch, pending.read));
  }

  private landOne(): void {
    const pending = this.pickPending();
    if (pending !== null) this.landRead(pending);
  }

  private landRead(pending: Pending): void {
    const { read } = pending;
    const answer = pending.answer ?? this.answer(read, this.uploaded);
    this.inFlight.delete(read.purpose);
    if (read.purpose !== "chats" && !this.isCurrent(read, read.purpose)) {
      // Only letting go moves the edge of a side while its read is out.
      this.tally.movedUnder += 1;
      this.apply(withPage(this.stretch, read, answer, this.seen));
      return;
    }
    if (pending.isStale) this.landStale(read, answer);
    else this.landUsed(pending, answer);
  }

  private isCurrent(read: StretchRead, side: StretchSide): boolean {
    const edge = this.stretch[side];
    if (edge.kind === "end") return false;
    if (edge.from === null || read.cursor === null) {
      return edge.from === read.cursor;
    }
    return order(edge.from, read.cursor) === 0;
  }

  private landStale(read: StretchRead, answer: StretchPage): void {
    const { rows, older, newer } = this.stretch;
    this.apply(withPage(this.stretch, read, answer, this.seen));
    this.failed.add(read.purpose);
    this.tally.refusedStale += 1;
    this.check(
      this.stretch.rows === rows &&
        this.stretch.older === older &&
        this.stretch.newer === newer,
      "a page read at too low a version was used",
    );
    this.check(
      stretchReads(this.stretch, this.seen).every(
        (offered) => offered.purpose !== read.purpose,
      ),
      "a page read at too low a version did not fail its read",
    );
  }

  private landUsed(pending: Pending, answer: StretchPage): void {
    const { read } = pending;
    if (read.purpose === "chats") this.countChats(pending, answer);
    this.apply(withPage(this.stretch, read, answer, this.seen));
    this.hasPage = true;
    for (const row of answer.rows) {
      if (this.isBetween(at(row.timestamp, row.eventId))) {
        this.known.add(row.eventId);
      }
    }
    if (read.purpose === "chats") this.noteAsked(pending, answer);
  }

  /** The held live rows a `chats` page's range covers, and those it misses. */
  private liveInRange(
    pending: Pending,
    answer: StretchPage,
  ): { readonly covered: string[]; readonly missed: string[] } {
    const { cursor } = pending.read;
    const covered: string[] = [];
    const missed: string[] = [];
    for (const row of this.stretch.rows) {
      const place = at(row.timestamp, row.eventId);
      const isInRange =
        (cursor === null || order(place, cursor) >= 0) &&
        (answer.next === null || order(place, answer.next) <= 0);
      if (row.peerEnd !== undefined || !isInRange) continue;
      const wasAsked =
        row.ingestVersion <= answer.readAt ||
        pending.heldAtStart.has(row.eventId);
      (wasAsked ? covered : missed).push(row.eventId);
    }
    return { covered, missed };
  }

  private countChats(pending: Pending, answer: StretchPage): void {
    const { covered, missed } = this.liveInRange(pending, answer);
    this.tally.chatsCovered += covered.length;
    this.tally.chatsMissed += missed.length;
  }

  private noteAsked(pending: Pending, answer: StretchPage): void {
    for (const id of this.liveInRange(pending, answer).covered) {
      this.asked.add(id);
    }
  }

  private isBetween(place: StretchPlace): boolean {
    const { older, newer } = this.stretch;
    const isAfterOlder =
      older.kind === "end" ||
      (older.from !== null && order(place, older.from) >= 0);
    const isBeforeNewer =
      newer.kind === "end" ||
      (newer.from !== null && order(place, newer.from) <= 0);
    return isAfterOlder && isBeforeNewer;
  }

  /** The opening's place, while no page has read it. */
  private unreadId(): string | null {
    const { older } = this.stretch;
    if (this.opening === null || older.kind === "end") return null;
    if (older.from === null || order(older.from, this.opening) !== 0) {
      return null;
    }
    return this.opening.eventId;
  }

  private verify(): void {
    const facts = [this.stretch, this.deletedBelow, this.known.size];
    if (facts.every((fact, index) => fact === this.verified[index])) return;
    this.verified = facts;
    const { rows } = this.stretch;
    this.check(rows.length <= 3_000, `${rows.length} rows are held`);
    this.check(!this.stretch.restart, "the stretch asks to be opened again");
    for (let index = 1; index < rows.length; index += 1) {
      const [a, b] = [rows[index - 1], rows[index]];
      if (order(at(a.timestamp, a.eventId), at(b.timestamp, b.eventId)) >= 0) {
        this.check(false, `rows are out of order at ${index}`);
      }
    }
    this.verifyContent();
  }

  private verifyContent(): void {
    const unread = this.unreadId();
    const wanted = this.sorted.filter(
      (event) =>
        event.row.ingestVersion >= this.deletedBelow &&
        event.place.eventId !== unread &&
        this.known.has(event.place.eventId) &&
        this.isBetween(event.place),
    );
    const held = this.stretch.rows.filter((row) => row.eventId !== unread);
    const wrong = wanted.findIndex(
      (event, index) => held[index]?.eventId !== event.place.eventId,
    );
    this.check(
      wrong === -1 && held.length === wanted.length,
      `${held.length} rows held, ${wanted.length} wanted, first difference at ${wrong}`,
    );
  }

  /** Answers every read until none is offered. */
  private drain(): void {
    for (const pending of [...this.inFlight.values()]) this.landRead(pending);
    this.retry();
    let reads = this.offered();
    for (let count = 0; reads.length > 0; count += 1) {
      this.step += 1;
      this.check(
        count < this.size.lastReads,
        "the reads do not come to an end",
      );
      this.hasStale = true;
      this.begin(reads[0]);
      for (const pending of [...this.inFlight.values()]) this.landRead(pending);
      this.verify();
      reads = this.offered();
    }
    const state = stretchState(this.stretch, this.seen);
    const { position } = this.seen;
    const isOutside = position !== null && !this.isBetween(position);
    this.check(
      state === (isOutside ? "outside" : "ready"),
      `the stretch ends ${state}`,
    );
  }
}

const SMALL: Size = {
  events: 400,
  uploaded: 160,
  steps: 160,
  pageRows: 12,
  lastReads: 200,
  behind: [25, 80, 200, 400],
  ahead: [0, 2, 10, 30],
  uploadBatch: 6,
};

const LARGE: Size = {
  events: 5_000,
  uploaded: 4_300,
  steps: 400,
  pageRows: 500,
  lastReads: 60,
  behind: [1_999, 2_700],
  ahead: [0, 250],
  uploadBatch: 30,
};

const SMALL_SEEDS = 120;
const LARGE_SEEDS = [1_001, 1_004];

describe("against a plain model of the feed", () => {
  it("holds exactly the known rows between its edges through every schedule", () => {
    const tally: Tally = {
      steps: 0,
      letGo: 0,
      readAgain: 0,
      refusedStale: 0,
      lateBetween: 0,
      slotted: 0,
      chatsCovered: 0,
      chatsMissed: 0,
      movedUnder: 0,
    };
    for (let seed = 1; seed <= SMALL_SEEDS; seed += 1) {
      new Schedule(seed, SMALL, tally).run();
    }
    for (const seed of LARGE_SEEDS) new Schedule(seed, LARGE, tally).run();

    expect(tally.letGo).toBeGreaterThan(0);
    expect(tally.readAgain).toBeGreaterThan(0);
    expect(tally.refusedStale).toBeGreaterThan(0);
    expect(tally.lateBetween).toBeGreaterThan(0);
    expect(tally.slotted).toBeGreaterThan(50);
    expect(tally.chatsCovered).toBeGreaterThan(50);
    expect(tally.chatsMissed).toBeGreaterThan(50);
    expect(tally.movedUnder).toBeGreaterThan(0);
  });
});

describe("withChatsRetry", () => {
  it("leaves a failed side failed, the same stretch without a failed chats read", () => {
    const { stretch, read } = start(openStretch({ kind: "head" }), "older");
    const failed = withReadFailed(stretch, read);

    expect(withChatsRetry(failed)).toBe(failed);
  });

  it("offers a failed chats read again, and no failed side", () => {
    const unnamed = { ...live("e", 50, 5), senderAgentId: "stranger" };
    const held = withLiveRows(heldFromB(), [unnamed], HUNGRY);
    const older = start(held, "older");
    const chats = start(older.stretch, "chats");
    const failed = withReadFailed(
      withReadFailed(chats.stretch, older.read),
      chats.read,
    );
    expect(purposes(failed, HUNGRY)).toEqual([]);

    expect(purposes(withChatsRetry(failed), HUNGRY)).toEqual(["chats"]);
  });
});
