import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import { describe, expect, it } from "vitest";
import {
  at,
  live,
  page,
  paged,
} from "@/lib/comm-graph/__tests__/held-stretch-fixture";
import {
  compareStretchPlaces,
  placeOfStretchRow,
  type StretchPlace,
  type StretchRead,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";
import type { StretchPageAnswer } from "@/lib/comm-graph/held-stretch-page";
import {
  HeldStretchReader,
  type StretchPosition,
  type StretchReaderTurn,
} from "@/lib/comm-graph/held-stretch-reader";

const LIVE: StretchPosition = { kind: "live" };
const FIRST: StretchPosition = { kind: "first" };

function rowId(index: number): string {
  return `e${String(index).padStart(5, "0")}`;
}

/** Message `index`, sent at ten times that and arrived as version `index`. */
function message(index: number): StretchRow {
  return paged(rowId(index), index * 10, index);
}

function placeOf(index: number): StretchPlace {
  return at(index * 10, rowId(index));
}

function atMessage(index: number): StretchPosition {
  return { kind: "at", place: placeOf(index) };
}

function ids(from: number, to: number): ReadonlyArray<string> {
  return Array.from({ length: to - from + 1 }, (_, offset) =>
    rowId(from + offset),
  );
}

function heldIds(reader: HeldStretchReader): ReadonlyArray<string> {
  return reader.stretch.rows.map((row) => row.eventId);
}

function cursorOf(row: StretchRow): HostCommunicationGraphCloudFeedCursor {
  return { ingestVersion: row.ingestVersion, eventId: row.eventId };
}

function headAt(ingestVersion: number): HostCommunicationGraphCloudFeedCursor {
  return { ingestVersion, eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff" };
}

function byArrival(a: StretchRow, b: StretchRow): number {
  return (
    a.ingestVersion - b.ingestVersion || a.eventId.localeCompare(b.eventId)
  );
}

interface Call {
  readonly read: StretchRead;
  readonly signal: AbortSignal;
  /** Picks the page from the rows the cloud has now, without sending it. */
  readonly pick: () => StretchPageAnswer;
  /** Sends what was picked, or picks now. Resolves once it has been taken. */
  readonly send: () => Promise<void>;
  readonly sendAnswer: (answer: StretchPageAnswer) => Promise<void>;
  readonly fail: (error: Error) => Promise<void>;
}

/**
 * The cloud and one computer's turns towards it: rows with arrival versions,
 * pages of them by the contract, each held back until the test sends it.
 */
class Cloud {
  readonly rows: StretchRow[];
  readonly calls: Call[] = [];
  /** Where the live feed was asked for from, each time. */
  readonly joins: Array<HostCommunicationGraphCloudFeedCursor | null> = [];
  readonly failures: unknown[] = [];
  changes = 0;
  private answered = 0;

  constructor(
    count: number,
    private readonly pageRows: number,
  ) {
    this.rows = Array.from({ length: count }, (_, index) => message(index + 1));
  }

  reader(
    position: StretchPosition,
    behind: number,
    ahead: number,
    liveBehind: number,
  ): HeldStretchReader {
    return new HeldStretchReader(
      position,
      {
        behind,
        ahead,
        liveBehind,
        isKnownChat: (chatId) => chatId.startsWith("k"),
      },
      () => {
        this.changes += 1;
      },
    );
  }

  turn(reader: HeldStretchReader): StretchReaderTurn {
    return {
      read: (read, signal) => this.receive(read, signal),
      follow: () => this.joins.push(reader.liveCursor),
      onPageAccepted: () => {},
      onReadFailed: (error) => this.failures.push(error),
    };
  }

  /** The reads not yet sent or failed, oldest first. */
  out(): ReadonlyArray<Call> {
    return this.calls.slice(this.answered);
  }

  /** Sends every read, and those it leads to, until none is left. */
  async sendAll(): Promise<void> {
    while (this.answered < this.calls.length) {
      await this.calls[this.answered].send();
    }
  }

  /** Delivers the rows that arrived after the last join, as the live feed does. */
  deliver(reader: HeldStretchReader): void {
    const since = this.joins.at(-1);
    if (since === undefined || since === null) throw new Error("not joined");
    const rows = this.rows
      .filter(
        (row) =>
          byArrival(row, {
            ...row,
            ingestVersion: since.ingestVersion,
            eventId: since.eventId,
          }) > 0,
      )
      .toSorted(byArrival)
      .map((row) => ({ ...row, peerEnd: undefined }));
    const newest = rows.at(-1);
    reader.takeRows(rows, newest === undefined ? null : cursorOf(newest));
  }

  answerTo(read: StretchRead): StretchPageAnswer {
    const { cursor, direction, includeCursor, maxRows } = read;
    const before = direction === "before";
    const inPlaceOrder = this.rows.toSorted((a, b) =>
      compareStretchPlaces(placeOfStretchRow(a), placeOfStretchRow(b)),
    );
    const beyond = inPlaceOrder.filter((row) => {
      if (cursor === null) return true;
      const step = compareStretchPlaces(placeOfStretchRow(row), cursor);
      if (step === 0) return includeCursor;
      return before ? step < 0 : step > 0;
    });
    const size = Math.min(maxRows, this.pageRows);
    const rows = before ? beyond.slice(-size) : beyond.slice(0, size);
    const reached = before ? rows.at(0) : rows.at(-1);
    const newest = this.rows.toSorted(byArrival).at(-1);
    if (newest === undefined) throw new Error("an empty cloud");
    return {
      page: page(
        rows,
        beyond.length > rows.length && reached !== undefined
          ? placeOfStretchRow(reached)
          : null,
        newest.ingestVersion,
      ),
      resumeCursor: headAt(newest.ingestVersion),
    };
  }

  private receive(
    read: StretchRead,
    signal: AbortSignal,
  ): Promise<StretchPageAnswer> {
    const { promise, reject, resolve } =
      Promise.withResolvers<StretchPageAnswer>();
    let picked: StretchPageAnswer | null = null;
    const pick = (): StretchPageAnswer => (picked ??= this.answerTo(read));
    // The reader listens first, so it has taken an answer once these resolve.
    const settled = async (): Promise<void> => {
      this.answered += 1;
      await promise.then(
        () => undefined,
        () => undefined,
      );
    };
    this.calls.push({
      read,
      signal,
      pick,
      send: () => {
        resolve(pick());
        return settled();
      },
      sendAnswer: (answer) => {
        resolve(answer);
        return settled();
      },
      fail: (error) => {
        reject(error);
        return settled();
      },
    });
    return promise;
  }
}

interface Opened {
  readonly cloud: Cloud;
  readonly reader: HeldStretchReader;
}

/** A reader whose turn has begun, nothing sent yet. */
function begun(
  cloud: Cloud,
  position: StretchPosition,
  behind: number,
  ahead: number,
): Opened {
  const reader = cloud.reader(position, behind, ahead, behind);
  reader.beginTurn(cloud.turn(reader));
  return { cloud, reader };
}

/** A reader that holds what `position` needs. */
async function ready(
  cloud: Cloud,
  position: StretchPosition,
  behind: number,
  ahead: number,
): Promise<Opened> {
  const opened = begun(cloud, position, behind, ahead);
  await cloud.sendAll();
  return opened;
}

function directions(calls: ReadonlyArray<Call>): ReadonlyArray<string> {
  return calls.map((call) => call.read.direction);
}

function aborted(calls: ReadonlyArray<Call>): ReadonlyArray<boolean> {
  return calls.map((call) => call.signal.aborted);
}

describe("HeldStretchReader opening", () => {
  it("follows after one newest page and seeks directly to an older place", async () => {
    const cloud = new Cloud(200, 4);
    const reader = cloud.reader(LIVE, 2, 2, 0);
    reader.beginTurn(cloud.turn(reader));
    await cloud.sendAll();

    expect(cloud.calls.map(({ read }) => read.cursor)).toEqual([null]);
    expect(cloud.joins).toEqual([headAt(200)]);
    expect(reader.isReady()).toBe(true);

    cloud.rows.push(
      paged("a-late-outside", 45, 201),
      paged("a-late-inside", 1985, 202),
    );
    cloud.deliver(reader);
    expect(heldIds(reader)).toEqual([
      ...ids(197, 198),
      "a-late-inside",
      ...ids(199, 200),
    ]);

    reader.ask(atMessage(5), null);
    expect(cloud.out().map(({ read }) => read.cursor)).toEqual([
      placeOf(5),
      placeOf(5),
    ]);
    await cloud.sendAll();
    reader.settle();
    expect(heldIds(reader)).toContain("a-late-outside");
    expect(heldIds(reader)).not.toContain("a-late-inside");
    expect(cloud.joins).toHaveLength(1);
  });

  it("joins the live feed once, after the first page, and reads on until ready", async () => {
    const { cloud, reader } = begun(new Cloud(10, 2), LIVE, 5, 3);
    expect(directions(cloud.out())).toEqual(["before"]);
    expect(cloud.calls[0].read.cursor).toBeNull();
    expect(cloud.joins).toEqual([]);
    expect(reader.liveCursor).toBeNull();

    await cloud.calls[0].send();

    expect(cloud.joins).toEqual([headAt(10)]);
    expect(reader.liveCursor).toEqual(headAt(10));
    expect(reader.isReady()).toBe(false);
    expect(cloud.changes).toBe(1);

    await cloud.sendAll();

    expect(cloud.calls.map((call) => call.read.cursor)).toEqual([
      null,
      placeOf(9),
      placeOf(7),
    ]);
    expect(heldIds(reader)).toEqual(ids(5, 10));
    expect(reader.isReady()).toBe(true);
    expect(cloud.joins).toHaveLength(1);
  });

  it.each([0, 1])(
    "takes the two opening pages at their earlier snapshot (page %s arrives first)",
    async (first) => {
      const { cloud, reader } = begun(new Cloud(10, 20), atMessage(5), 2, 2);
      const [older, newer] = cloud.out();
      newer.pick();
      const late = paged("a-late", 45, 12);
      cloud.rows.push(message(11), late);
      older.pick();
      await cloud.calls[first].send();
      expect(cloud.joins).toEqual([]);

      await cloud.calls[1 - first].send();

      expect(reader.stretch.older.kind).toBe("end");
      expect(reader.stretch.newer.kind).toBe("end");
      expect(cloud.joins).toEqual([headAt(10)]);
      expect(reader.isReady()).toBe(true);
      expect(heldIds(reader)).toEqual(ids(1, 10));

      reader.takeRows([live(rowId(11), 110, 11)], cursorOf(message(11)));
      expect(heldIds(reader)).toEqual(ids(1, 11));
      reader.endTurn();
      reader.beginTurn(cloud.turn(reader));
      expect(cloud.joins.at(-1)).toEqual(cursorOf(message(11)));
      cloud.deliver(reader);

      expect(heldIds(reader)).toEqual([...ids(1, 4), "a-late", ...ids(5, 11)]);
      expect(reader.isReady()).toBe(true);
    },
  );

  it("completes from an older page at a later head before the tail delivers a row", async () => {
    const { cloud, reader } = begun(new Cloud(10, 2), LIVE, 3, 0);
    await cloud.calls[0].send();
    cloud.rows.push(paged("a-late", 75, 11));

    await cloud.sendAll();

    expect(cloud.joins).toEqual([headAt(10)]);
    expect(reader.isReady()).toBe(true);
    expect(heldIds(reader)).toEqual(ids(6, 10));

    cloud.deliver(reader);
    expect(heldIds(reader)).toEqual([...ids(6, 7), "a-late", ...ids(8, 10)]);
  });

  it("takes a page at the caught-up head and still resumes from the stream's raw cursor", async () => {
    const { cloud, reader } = await ready(new Cloud(10, 5), LIVE, 2, 2);
    const raw = cursorOf(message(11));
    reader.takeRows([live(rowId(11), 110, 11)], raw);
    reader.caughtUp(raw, 12);
    reader.endTurn();
    reader.beginTurn(cloud.turn(reader));
    expect(cloud.joins.at(-1)).toEqual(raw);

    reader.ask(atMessage(3), null);
    cloud.rows.push(message(11), paged("a-older", 25, 12));
    await cloud.sendAll();
    reader.settle();

    expect(reader.isReady()).toBe(true);
    expect(heldIds(reader)).toContain("a-older");
  });

  it("asks again from the same position if a page predates what the tail had already brought", async () => {
    const { cloud, reader } = await ready(new Cloud(10, 4), LIVE, 2, 2);
    cloud.rows.push(paged("a-late", 45, 11));
    cloud.deliver(reader);
    reader.ask(atMessage(5), null);

    const older = cloud.out()[0];
    const stale = cloud.answerTo(older.read);
    await older.sendAnswer({
      page: {
        ...stale.page,
        rows: stale.page.rows.filter((row) => row.ingestVersion !== 11),
        readAt: 10,
      },
      resumeCursor: headAt(10),
    });
    const retry = cloud.calls.at(-1);
    expect(retry).not.toBe(older);
    expect(retry?.read).toEqual(older.read);
    await cloud.sendAll();
    reader.settle();

    expect(reader.isReady()).toBe(true);
    expect(heldIds(reader)).toContain("a-late");
  });

  it("fails a required read when two answers are older than its requested snapshot", async () => {
    const { cloud, reader } = await ready(new Cloud(10, 4), LIVE, 2, 2);
    reader.caughtUp(null, 12);
    reader.ask(atMessage(5), null);
    const [older, newer] = cloud.out();
    await older.send();
    const retry = cloud.calls.at(-1);
    if (retry === undefined || retry === older)
      throw new Error("the page was not retried");
    await retry.send();

    expect(cloud.failures).toHaveLength(1);
    expect(reader.isReady()).toBe(false);
    const asked = cloud.calls.length;
    await newer.send();
    expect(cloud.calls).toHaveLength(asked);
  });

  it("holds a row that arrives between the first page and the joining", async () => {
    const { cloud, reader } = begun(new Cloud(10, 500), LIVE, 2, 2);
    cloud.calls[0].pick();
    cloud.rows.push(message(11));

    await cloud.calls[0].send();
    cloud.deliver(reader);

    expect(heldIds(reader)).toEqual(ids(1, 11));
  });

  it("asks the same place again as a new request after a live row", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), LIVE, 2, 2);
    reader.ask(atMessage(5), null);
    const [older] = cloud.out();
    reader.ask(LIVE, null);
    await cloud.sendAll();

    cloud.rows.push(paged("a-late", 45, 21));
    cloud.deliver(reader);
    reader.ask(atMessage(5), null);

    const again = cloud.out()[0];
    expect(again.read).toEqual(older.read);
    await cloud.sendAll();
    reader.settle();
    expect(heldIds(reader)).toContain("a-late");
  });
});

describe("HeldStretchReader turns", () => {
  it.each([
    { how: "an answer", later: (call: Call) => call.send() },
    { how: "a failure", later: (call: Call) => call.fail(new Error("gone")) },
  ])(
    "drops what is out when a turn ends, $how later changing nothing",
    async ({ later }) => {
      const { cloud, reader } = begun(new Cloud(10, 2), LIVE, 5, 2);
      await cloud.calls[0].send();
      const out = cloud.calls[1];

      reader.endTurn();

      expect(out.signal.aborted).toBe(true);
      await later(out);
      // The feed of the ended turn has no say any more.
      reader.takeRows([live(rowId(11), 110, 11)], cursorOf(message(11)));
      expect(heldIds(reader)).toEqual(ids(9, 10));
      expect(cloud.changes).toBe(1);
      expect(cloud.failures).toEqual([]);
      expect(cloud.calls).toHaveLength(2);

      reader.beginTurn(cloud.turn(reader));

      expect(cloud.joins).toEqual([headAt(10), headAt(10)]);
      expect(cloud.out().map((call) => call.read.cursor)).toEqual([placeOf(9)]);
      await cloud.sendAll();
      expect(heldIds(reader)).toEqual(ids(5, 10));
      expect(reader.isReady()).toBe(true);
    },
  );

  it("asks nothing of a turn that has ended", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), LIVE, 2, 2);
    reader.endTurn();

    reader.ask(atMessage(5), null);
    reader.deleteBelow(19);

    expect(cloud.calls).toHaveLength(1);
  });

  it("is not failed by a read of the ended turn that fails in the next", async () => {
    const { cloud, reader } = begun(new Cloud(10, 2), LIVE, 5, 2);
    await cloud.calls[0].send();
    reader.endTurn();
    reader.beginTurn(cloud.turn(reader));

    await cloud.calls[1].fail(new Error("gone"));

    expect(cloud.failures).toEqual([]);
    await cloud.sendAll();
    expect(reader.isReady()).toBe(true);
  });

  it("asks for both opening pages again if a turn ends before both are in", async () => {
    const { cloud, reader } = begun(new Cloud(10, 500), atMessage(5), 2, 2);
    await cloud.calls[0].send();

    reader.endTurn();
    cloud.rows.push(paged("a-late", 45, 11));
    reader.beginTurn(cloud.turn(reader));

    expect(cloud.joins).toEqual([]);
    expect(directions(cloud.calls.slice(2))).toEqual(["before", "after"]);
    await cloud.sendAll();
    expect(cloud.joins).toEqual([headAt(11)]);
    expect(heldIds(reader)).toEqual([...ids(1, 4), "a-late", ...ids(5, 10)]);
    expect(reader.isReady()).toBe(true);
  });

  it("joins the next turn's live feed from as far as the last one came", async () => {
    const { cloud, reader } = await ready(new Cloud(10, 500), LIVE, 2, 2);
    reader.takeRows([], { ingestVersion: 14, eventId: "withheld" });
    reader.takeRows([], null);

    reader.endTurn();
    reader.beginTurn(cloud.turn(reader));

    expect(cloud.joins.at(-1)).toEqual({
      ingestVersion: 14,
      eventId: "withheld",
    });
  });
});

describe("HeldStretchReader failures", () => {
  // The turn's owner does not end the turn in these: the reader holds by itself.
  it("reports a failed read once, reading nothing more until the next turn", async () => {
    const { cloud, reader } = begun(new Cloud(10, 2), LIVE, 5, 2);
    await cloud.calls[0].send();
    const error = new Error("no answer");

    await cloud.calls[1].fail(error);
    cloud.rows.push(message(11));
    cloud.deliver(reader);
    reader.ask(atMessage(3), null);
    reader.ask(LIVE, null);
    reader.deleteBelow(1);

    expect(cloud.failures).toEqual([error]);
    expect(cloud.calls).toHaveLength(2);
    expect(heldIds(reader)).toEqual(ids(9, 11));
    expect(reader.isReady()).toBe(false);

    reader.beginTurn(cloud.turn(reader));

    expect(cloud.out().map((call) => call.read.cursor)).toEqual([placeOf(9)]);
    await cloud.sendAll();
    expect(heldIds(reader)).toEqual(ids(5, 11));
    expect(reader.isReady()).toBe(true);
  });

  it.each([
    { side: "older", failing: 0, otherFirst: false },
    { side: "older", failing: 0, otherFirst: true },
    { side: "newer", failing: 1, otherFirst: false },
    { side: "newer", failing: 1, otherFirst: true },
  ])(
    "reports a failed first $side read once (the other landing first: $otherFirst)",
    async ({ failing, otherFirst }) => {
      const { cloud, reader } = begun(new Cloud(10, 2), atMessage(5), 3, 3);
      const out = cloud.out();
      const failed = out[failing];
      const other = out[1 - failing];
      const error = new Error("no answer");

      if (otherFirst) await other.send();
      const sent = cloud.calls.length;
      await failed.fail(error);
      if (!otherFirst) await other.send();

      expect(cloud.failures).toEqual([error]);
      // The page that was in may have led to a read on; the failure does not.
      // A page that was still out opens the live feed when it lands.
      await cloud.sendAll();
      expect(cloud.calls).toHaveLength(sent);
      expect(cloud.joins).toHaveLength(1);
      expect(reader.isReady()).toBe(false);
    },
  );

  it.each([
    { side: "older", failing: 0 },
    { side: "newer", failing: 1 },
  ])(
    "joins the live feed when the first $side read fails after the other page is in",
    async ({ failing }) => {
      // Pages large enough that no further read is out to open the feed.
      const cloud = new Cloud(10, 500);
      const reader = cloud.reader(atMessage(5), 3, 3, 3);
      const joinsWhenTold: number[] = [];
      reader.beginTurn({
        ...cloud.turn(reader),
        onReadFailed: () => joinsWhenTold.push(cloud.joins.length),
      });
      const out = cloud.out();

      await out[1 - failing].send();
      await out[failing].fail(new Error("no answer"));

      expect(cloud.joins).toEqual([headAt(10)]);
      // Before the report, on which the turn's owner may end the turn.
      expect(joinsWhenTold).toEqual([1]);
    },
  );

  it("takes the live feed's rows after a failed read", async () => {
    const { cloud, reader } = begun(new Cloud(10, 2), atMessage(5), 3, 3);
    const [older, newer] = cloud.out();
    await older.fail(new Error("no answer"));
    await newer.send();

    cloud.rows.push(paged("a-late", 55, 11));
    cloud.deliver(reader);

    expect(heldIds(reader)).toEqual(["a-late", rowId(6), rowId(7)]);
    expect(cloud.calls).toHaveLength(2);
  });

  it("reports two needed reads that fail once", async () => {
    const { cloud } = begun(new Cloud(10, 2), atMessage(5), 3, 3);
    const [older, newer] = cloud.out();
    const error = new Error("first");

    await older.fail(error);
    await newer.fail(new Error("second"));

    expect(cloud.failures).toEqual([error]);
  });

  it("says nothing of a failed read ahead until the position needs that side", async () => {
    const { cloud, reader } = await ready(new Cloud(10, 4), LIVE, 2, 0);
    reader.ask(LIVE, "older");
    const [spare] = cloud.out();

    await spare.fail(new Error("no answer"));
    cloud.rows.push(message(11));
    cloud.deliver(reader);

    expect(cloud.failures).toEqual([]);
    expect(reader.isReady()).toBe(true);
    expect(cloud.out()).toEqual([]);

    reader.ask(atMessage(8), "older");
    reader.ask(atMessage(7), "older");

    expect(cloud.failures).toEqual([null]);
    expect(cloud.out()).toEqual([]);

    reader.endTurn();
    reader.beginTurn(cloud.turn(reader));

    expect(cloud.out().map((call) => call.read)).toEqual([spare.read]);
  });

  it("releases the old stretch's request slot and retries it on return", async () => {
    const { cloud, reader } = begun(new Cloud(20, 2), LIVE, 5, 2);
    await cloud.calls[0].send();
    const leaving = cloud.calls[1];
    reader.ask(atMessage(3), null);

    expect(leaving.signal.aborted).toBe(true);
    await leaving.fail(new Error("no answer"));

    reader.ask(LIVE, null);
    expect(cloud.calls.at(-1)?.read).toEqual(leaving.read);
    expect(cloud.failures).toEqual([]);
  });

  it("sends nothing for a far position after a report, and reads for it next turn", async () => {
    const { cloud, reader } = begun(new Cloud(30, 2), LIVE, 5, 2);
    await cloud.calls[0].send();
    await cloud.calls[1].fail(new Error("no answer"));

    reader.ask(atMessage(5), null);

    expect(cloud.calls).toHaveLength(2);
    reader.beginTurn(cloud.turn(reader));
    expect(cloud.out().map((call) => call.read.cursor)).toEqual([
      placeOf(5),
      placeOf(5),
    ]);
    await cloud.sendAll();
    expect(reader.isReady()).toBe(true);
  });

  it("asks a failed chat entry again on the next live row, and reports nothing", async () => {
    const { cloud, reader } = await ready(new Cloud(4, 500), LIVE, 2, 2);
    const unnamed = { ...message(5), senderAgentId: "stranger" };
    cloud.rows.push(unnamed);
    cloud.deliver(reader);
    const [first] = cloud.out();
    expect(first.read.purpose).toBe("chats");

    await first.fail(new Error("no answer"));
    // A frame that only moves the feed on asks for nothing.
    reader.takeRows([], cursorOf(unnamed));

    expect(cloud.failures).toEqual([]);
    expect(cloud.out()).toEqual([]);

    cloud.rows.push(message(6));
    cloud.deliver(reader);

    expect(cloud.out().map((call) => call.read)).toEqual([first.read]);
  });

  it("starts the next page when a failed chat read releases its direction", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), atMessage(5), 1, 1);
    const unnamed = { ...paged("a-late", 65, 21), senderAgentId: "stranger" };
    cloud.rows.push(unnamed);
    cloud.deliver(reader);
    const [card] = cloud.out();
    expect(card.read.purpose).toBe("chats");

    reader.ask(atMessage(9), null);
    expect(cloud.out()).toEqual([card]);
    expect(reader.isReady()).toBe(false);

    await card.fail(new Error("card unavailable"));

    expect(cloud.out().map(({ read }) => read.purpose)).toEqual(["newer"]);
    expect(cloud.failures).toEqual([]);
    await cloud.sendAll();
    expect(reader.isReady()).toBe(true);
    expect(cloud.calls.filter(({ read }) => read.purpose === "chats")).toEqual([
      card,
    ]);
  });

  it("reports a page that gets no further, when its side is needed", async () => {
    const { cloud, reader } = begun(new Cloud(10, 4), LIVE, 2, 2);
    await cloud.calls[0].send();
    reader.endTurn();
    reader.beginTurn(cloud.turn(reader));
    reader.ask(LIVE, "older");
    const [spare] = cloud.out();

    await spare.sendAnswer({
      page: page([], spare.read.cursor, 10),
      resumeCursor: headAt(10),
    });

    expect(cloud.failures).toEqual([]);
    expect(reader.isReady()).toBe(true);

    reader.ask(atMessage(8), null);

    expect(cloud.failures).toEqual([null]);
    expect(cloud.out()).toEqual([]);
  });

  it("reports a needed page that gets no further at once", async () => {
    const { cloud } = begun(new Cloud(10, 2), LIVE, 5, 2);
    await cloud.calls[0].send();
    const stuck = cloud.calls[1];

    await stuck.sendAnswer({
      page: page([], stuck.read.cursor, 10),
      resumeCursor: headAt(10),
    });

    expect(cloud.failures).toEqual([null]);
    expect(cloud.out()).toEqual([]);
  });

  it("goes on past an empty page with a next, and ends a side on one without", async () => {
    const { cloud, reader } = begun(new Cloud(10, 2), LIVE, 5, 2);
    await cloud.calls[0].send();
    await cloud.calls[1].sendAnswer({
      page: page([], placeOf(4), 10),
      resumeCursor: headAt(10),
    });

    expect(cloud.out().map((call) => call.read.cursor)).toEqual([placeOf(4)]);

    await cloud.out()[0].sendAnswer({
      page: page([], null, 10),
      resumeCursor: headAt(10),
    });

    expect(reader.stretch.older).toEqual({ kind: "end" });
    expect(cloud.out()).toEqual([]);
    expect(cloud.failures).toEqual([]);
    expect(reader.isReady()).toBe(true);
  });
});

describe("HeldStretchReader jumps", () => {
  it("holds the old stretch until the jump is settled, live rows reaching both", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), LIVE, 2, 2);
    const before = heldIds(reader);

    reader.ask(atMessage(5), null);

    expect(reader.isReady()).toBe(false);
    for (const call of cloud.out()) call.pick();
    cloud.rows.push(paged("a-late", 45, 21), message(22));
    cloud.deliver(reader);
    await cloud.sendAll();
    expect(reader.isReady()).toBe(true);
    expect(heldIds(reader)).toEqual([...before, rowId(22)]);

    reader.settle();

    expect(heldIds(reader)).toContain("a-late");
    expect(heldIds(reader)).toContain(rowId(5));
    expect(reader.isReady()).toBe(true);
  });

  it("aborts the reads of a jump that a newer one replaces", async () => {
    const { cloud, reader } = await ready(new Cloud(30, 4), LIVE, 2, 2);
    reader.ask(atMessage(5), null);
    const replaced = cloud.out();

    reader.ask(atMessage(15), null);

    expect(aborted(replaced)).toEqual([true, true]);
    const changes = cloud.changes;
    for (const call of replaced) await call.send();
    expect(cloud.changes).toBe(changes);
    await cloud.sendAll();
    reader.settle();
    expect(heldIds(reader)).toContain(rowId(15));
    expect(heldIds(reader)).not.toContain(rowId(5));
  });

  it("asks nothing more for a position already being read", async () => {
    const { cloud, reader } = await ready(new Cloud(30, 4), LIVE, 2, 2);
    reader.ask(atMessage(5), null);
    const out = cloud.out();

    reader.ask(atMessage(5), null);

    expect(cloud.out()).toEqual(out);
    expect(aborted(out)).toEqual([false, false]);
  });

  it("aborts the reads of the stretch a settled jump leaves", async () => {
    const { cloud, reader } = begun(new Cloud(20, 4), LIVE, 5, 2);
    await cloud.calls[0].send();
    const leaving = cloud.calls[1];
    reader.ask(atMessage(5), null);

    reader.settle();

    expect(leaving.signal.aborted).toBe(true);
  });

  it("keeps the reads of the stretch it settled on", async () => {
    const { cloud, reader } = await ready(new Cloud(30, 8), LIVE, 2, 2);
    reader.ask(atMessage(5), "newer");
    const [older, newer] = cloud.out();
    await older.send();
    await newer.send();
    const [spare] = cloud.out();

    reader.settle();
    reader.ask(atMessage(6), "newer");

    expect(spare.signal.aborted).toBe(false);
  });

  it("opens another stretch for a place while the first message is being read", async () => {
    const { cloud, reader } = await ready(new Cloud(30, 4), LIVE, 2, 2);
    reader.ask(FIRST, null);
    const [first] = cloud.out();

    reader.ask(atMessage(15), null);

    expect(first.signal.aborted).toBe(true);
    expect(
      cloud
        .out()
        .slice(1)
        .map((call) => call.read.cursor),
    ).toEqual([placeOf(15), placeOf(15)]);
  });

  it("tells two places of one millisecond apart", async () => {
    const cloud = new Cloud(0, 2);
    const together = (index: number): StretchRow =>
      paged(rowId(index), 100, index);
    cloud.rows.push(
      ...Array.from({ length: 20 }, (_, index) => together(index + 1)),
    );
    const { reader } = await ready(
      cloud,
      { kind: "at", place: at(100, rowId(5)) },
      1,
      1,
    );

    reader.ask({ kind: "at", place: at(100, rowId(15)) }, null);

    expect(cloud.out().map((call) => call.read.cursor)).toEqual([
      at(100, rowId(15)),
      at(100, rowId(15)),
    ]);
  });

  it("drops the second stretch on going back into the first", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), LIVE, 2, 2);
    const before = heldIds(reader);
    reader.ask(atMessage(5), null);
    const second = cloud.out();

    reader.ask(LIVE, null);

    expect(aborted(second)).toEqual([true, true]);
    expect(reader.isReady()).toBe(true);
    reader.settle();
    expect(heldIds(reader)).toEqual(before);
  });

  it.each([
    { landed: "before", sendFirst: false },
    { landed: "after", sendFirst: true },
  ])(
    "still joins the live feed when a jump is given up $landed an abandoned page arrives",
    async ({ sendFirst }) => {
      const { cloud, reader } = begun(new Cloud(20, 4), LIVE, 2, 2);
      const [head] = cloud.out();
      reader.ask(atMessage(5), null);
      if (sendFirst) await head.send();
      expect(cloud.joins).toEqual([]);

      reader.ask(LIVE, null);
      if (!sendFirst) await head.send();
      expect(cloud.joins).toEqual([]);

      await cloud.calls.at(-1)?.send();
      expect(cloud.joins).toEqual([headAt(20)]);
    },
  );

  it("goes to live by a second stretch from the newest message", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), atMessage(5), 2, 2);
    const sent = cloud.calls.length;

    reader.ask(LIVE, null);

    expect(cloud.calls.slice(sent).map((call) => call.read)).toEqual([
      {
        purpose: "older",
        direction: "before",
        cursor: null,
        includeCursor: false,
        maxRows: 500,
      },
    ]);
    await cloud.sendAll();
    reader.settle();
    expect(heldIds(reader)).toEqual(ids(17, 20));
  });

  it("goes to live with no read from a stretch that reaches it", async () => {
    const { cloud, reader } = await ready(new Cloud(10, 500), LIVE, 2, 2);
    reader.ask(atMessage(5), null);

    reader.ask(LIVE, null);

    expect(cloud.calls).toHaveLength(1);
    expect(reader.isReady()).toBe(true);
  });

  it("goes to the first message, ready with the rows ahead of it", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 3), LIVE, 2, 3);
    const sent = cloud.calls.length;

    reader.ask(FIRST, null);

    expect(cloud.calls.slice(sent).map((call) => call.read)).toEqual([
      {
        purpose: "newer",
        direction: "after",
        cursor: null,
        includeCursor: false,
        maxRows: 500,
      },
    ]);
    expect(reader.isReady()).toBe(false);
    await cloud.calls[sent].send();
    expect(reader.isReady()).toBe(false);
    expect(cloud.calls[sent + 1].read.cursor).toEqual(placeOf(3));
    await cloud.sendAll();
    expect(reader.isReady()).toBe(true);
    reader.settle();
    expect(heldIds(reader)).toEqual(ids(1, 6));
  });

  it("goes to the first message with no read from a stretch that begins there", async () => {
    const { cloud, reader } = await ready(new Cloud(10, 500), LIVE, 2, 2);

    reader.ask(FIRST, null);

    expect(cloud.calls).toHaveLength(1);
    expect(reader.isReady()).toBe(true);
  });

  it("reads ahead of playing, ready over a page boundary", async () => {
    const { cloud, reader } = await ready(new Cloud(30, 8), atMessage(5), 2, 2);
    const newest = reader.stretch.rows.at(-1);
    expect(newest?.eventId).toBe(rowId(13));

    reader.ask(atMessage(6), "newer");

    const [next] = cloud.out();
    expect(next.read.cursor).toEqual(placeOf(13));
    for (const index of [8, 10, 11]) {
      reader.ask(atMessage(index), "newer");
      expect(reader.isReady()).toBe(true);
    }
    await next.send();
    reader.ask(atMessage(14), "newer");
    expect(reader.isReady()).toBe(true);
    expect(cloud.failures).toEqual([]);
  });
});

describe("HeldStretchReader overflow and deletion", () => {
  it("reads everything anew, on a new live feed, when too many rows wait", async () => {
    const cloud = new Cloud(10, 2);
    const { reader } = begun(cloud, LIVE, 5, 2);
    await cloud.calls[0].send();
    const older = cloud.calls[1];
    // Sent before every message held, and uploaded while the page is out.
    cloud.rows.push(
      ...Array.from({ length: 3_001 }, (_, index) =>
        paged(`early${String(index).padStart(5, "0")}`, 1, 11 + index),
      ),
    );

    cloud.deliver(reader);

    expect(older.signal.aborted).toBe(true);
    expect(reader.stretch.rows).toEqual([]);
    const [head] = cloud.out().slice(1);
    expect(head.read.cursor).toBeNull();
    // The old feed is not listened to while the new first page is out.
    reader.takeRows([live(rowId(9_000), 90_000, 9_000)], null);
    await older.send();
    expect(reader.stretch.rows).toEqual([]);
    await head.send();

    expect(cloud.joins).toEqual([headAt(10), head.pick().resumeCursor]);
    expect(heldIds(reader)).toEqual(ids(9, 10));
  });

  /**
   * Opened at a place, told of a failed read, then asked for live, whose own
   * stretch cannot hold what comes over the feed before its first page.
   */
  async function overflowedAfterReport(error: Error): Promise<Opened> {
    const { cloud, reader } = begun(new Cloud(30, 4), atMessage(5), 2, 2);
    const [older, newer] = cloud.out();
    await older.fail(error);
    await newer.send();
    reader.ask(LIVE, null);
    expect(cloud.failures).toEqual([error]);
    expect(cloud.out()).toEqual([]);

    cloud.rows.push(
      ...Array.from({ length: 3_001 }, (_, index) => message(31 + index)),
    );
    cloud.deliver(reader);

    return { cloud, reader };
  }

  it("opens anew after a reported failure when too many rows wait", async () => {
    const { cloud, reader } = await overflowedAfterReport(new Error("gone"));
    expect(cloud.out().map((call) => call.read.cursor)).toEqual([null]);

    await cloud.sendAll();

    expect(cloud.joins).toEqual([headAt(30), headAt(3_031)]);
    expect(heldIds(reader)).toEqual(ids(3_028, 3_031));
    expect(reader.isReady()).toBe(true);
  });

  it("reports again when the page it opens anew with fails too", async () => {
    const first = new Error("gone");
    const second = new Error("gone again");
    const { cloud } = await overflowedAfterReport(first);
    const sent = cloud.calls.length;
    const [head] = cloud.out();

    await head.fail(second);

    expect(cloud.failures).toEqual([first, second]);
    expect(cloud.calls).toHaveLength(sent);
  });

  it("reads anew for the position asked, as it was moving, when a jump overflows", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), LIVE, 2, 2);
    reader.ask(atMessage(5), "newer");
    const jump = cloud.out();
    cloud.rows.push(
      ...Array.from({ length: 3_001 }, (_, index) => message(21 + index)),
    );

    cloud.deliver(reader);

    expect(aborted(jump)).toEqual([true, true]);
    expect(
      cloud
        .out()
        .slice(2)
        .map((call) => call.read.cursor),
    ).toEqual([placeOf(5), placeOf(5)]);
    for (const call of jump) await call.send();
    await cloud.sendAll();
    expect(reader.isReady()).toBe(true);
    // Read well ahead of the position, as for one that plays.
    expect(reader.stretch.rows.length).toBeGreaterThan(250);
  });

  it("keeps a deletion frontier for a seek made after the deletion", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), LIVE, 2, 2);
    reader.deleteBelow(10);
    reader.ask(atMessage(3), null);
    await cloud.sendAll();
    reader.settle();

    expect(reader.isReady()).toBe(true);
    expect(heldIds(reader)).toEqual(ids(10, 11));
  });

  it("takes a deletion into both stretches, and reads what is short then", async () => {
    const { cloud, reader } = await ready(new Cloud(20, 4), LIVE, 2, 2);
    reader.ask(atMessage(5), null);
    await cloud.sendAll();
    expect(heldIds(reader)).toEqual(ids(17, 20));

    reader.deleteBelow(19);

    expect(heldIds(reader)).toEqual(ids(19, 20));
    // Short on both sides now, of which only the older can be read.
    expect(cloud.out().length).toBeGreaterThan(0);
    reader.settle();
    expect(heldIds(reader)).toEqual([]);
  });
});
