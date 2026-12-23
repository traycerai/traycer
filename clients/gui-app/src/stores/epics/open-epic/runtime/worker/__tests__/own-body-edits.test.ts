import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { NO_SESSION_RECORDS, type SessionRecords } from "../../session-records";
import { OwnBodyEdits, statePlacing } from "../own-body-edits";

const X = "earlier-doc";
const D = "current-doc";

/** One letter after another, each as the update it made. */
function type(doc: Y.Doc, letters: string): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const record = (update: Uint8Array) => {
    updates.push(update);
  };
  const text = doc.getText("body");
  doc.on("update", record);
  for (const letter of letters) text.insert(text.length, letter);
  doc.off("update", record);
  return updates;
}

function docOf(clientID: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  return doc;
}

const id = (sequence: number) => ({
  binding: "window",
  docGuid: X,
  sequence,
});

function world(letters: string) {
  const own = new OwnBodyEdits();
  const typed = type(docOf(1), letters);
  for (const [sequence, update] of typed.entries())
    own.typed(id(sequence), update, undefined);
  const target = docOf(2);
  const placed = type(target, letters);
  const read = (records: SessionRecords) =>
    own
      .readPlaced({ docGuid: D, holds: Y.snapshot(target), records }, [])
      .map(({ docGuid, snapshotBase64 }) => ({
        docGuid,
        clocks: Object.fromEntries(
          Y.decodeSnapshot(
            Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
          ).sv,
        ),
      }));
  return { own, placed, target, read };
}

const translated = (update: Uint8Array) =>
  ({ kind: "translated", placedIn: D, update }) as const;

describe("what a window's own edits prove it placed", () => {
  it("names nothing before anything is placed", () => {
    expect(world("cat").read(NO_SESSION_RECORDS)).toEqual([]);
  });

  it("ends at the first edit it did not place", () => {
    const { own, placed, read } = world("cat");
    own.place(id(0), translated(placed[0]));
    own.place(id(2), translated(placed[2]));
    expect(read(NO_SESSION_RECORDS)).toEqual([
      { docGuid: X, clocks: { 1: 1 } },
    ]);
  });

  it("leaves out an edit it recognised by its words, and all after it", () => {
    const { own, placed, read } = world("cat");
    own.place(id(0), translated(placed[0]));
    own.place(id(1), { kind: "recognised", placedIn: D });
    own.place(id(1), translated(placed[1]));
    own.place(id(2), translated(placed[2]));
    expect(read(NO_SESSION_RECORDS)).toEqual([
      { docGuid: X, clocks: { 1: 1 } },
    ]);
  });

  it("leaves out an edit that was not placed whole", () => {
    const { own, target, read } = world("c");
    own.place(id(0), translated(type(target, "x")[0]));
    expect(read(NO_SESSION_RECORDS)).toEqual([]);
  });

  it("does not count a refused placing, until a server holds it", () => {
    const { own, placed, target, read } = world("cat");
    for (const [sequence, update] of placed.entries())
      own.place(id(sequence), translated(update));
    own.refuse(D);
    expect(read(NO_SESSION_RECORDS)).toEqual([
      { docGuid: X, clocks: { 1: 3 } },
    ]);

    const fresh = own.readPlaced(
      { docGuid: D, holds: Y.emptySnapshot, records: NO_SESSION_RECORDS },
      [],
    );
    expect(fresh).toEqual([]);
    target.destroy();
  });

  it("says nothing the server's record says already", () => {
    const { own, placed, read } = world("cat");
    for (const [sequence, update] of placed.entries())
      own.place(id(sequence), translated(update));
    const known = Y.createSnapshot(Y.createDeleteSet(), new Map([[1, 3]]));
    expect(read(new Map([[X, [known]]]))).toEqual([]);
  });

  it("ends at the first letter somebody else has deleted since", () => {
    const { own, placed, target, read } = world("cat");
    for (const [sequence, update] of placed.entries())
      own.place(id(sequence), translated(update));
    const other = docOf(9);
    Y.applyUpdate(other, Y.encodeStateAsUpdate(target));
    other.getText("body").delete(1, 1);
    Y.applyUpdate(target, Y.encodeStateAsUpdate(other));
    expect(read(NO_SESSION_RECORDS)).toEqual([
      { docGuid: X, clocks: { 1: 1 } },
    ]);
  });

  it("still names a letter this window deleted itself", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    const [first, second] = [source, target].map((doc) => {
      const updates = type(doc, "cat");
      doc.on("update", (update: Uint8Array) => updates.push(update));
      doc.getText("body").delete(1, 1);
      return updates;
    });
    for (const [sequence, update] of first.entries()) {
      own.typed(id(sequence), update, undefined);
      own.place(id(sequence), translated(second[sequence]));
    }
    const [{ snapshotBase64 }] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: NO_SESSION_RECORDS,
      },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(Object.fromEntries(stated.sv)).toEqual({ 1: 3 });
    expect(stated.ds.clients.get(1)).toMatchObject([{ clock: 1, len: 1 }]);
  });

  it("goes past no letter a record lists as deleted", () => {
    const { own, placed, read } = world("cats");
    for (const sequence of [0, 1, 2])
      own.place(id(sequence), { kind: "recognised", placedIn: D });
    own.place(id(3), translated(placed[3]));
    const first = docOf(1);
    type(first, "cat");
    first.getText("body").delete(1, 1);
    const record = Y.snapshot(first);
    expect(read(new Map([[X, [record]]]))).toEqual([]);
  });

  it("goes past no letter that was deleted where it was placed last", () => {
    const { own, placed, target } = world("cats");
    for (const sequence of [0, 1, 2])
      own.place(id(sequence), translated(placed[sequence]));
    target.getText("body").delete(1, 1);
    const next = docOf(3);
    const [placedNext] = type(next, "s");
    own.place(id(3), {
      kind: "translated",
      placedIn: "next-doc",
      update: placedNext,
    });
    const stated = own.readPlaced(
      {
        docGuid: "next-doc",
        holds: Y.snapshot(next),
        records: new Map([
          [X, [Y.createSnapshot(Y.createDeleteSet(), new Map([[1, 3]]))]],
          [D, [Y.snapshot(target)]],
        ]),
      },
      [],
    );
    expect(stated).toEqual([]);
  });

  it("names nobody else's edits", () => {
    const { own, placed, read } = world("c");
    const other = docOf(9);
    own.typed(
      { ...id(7), sequence: 7 },
      Y.mergeUpdates([type(other, "z")[0], type(docOf(1), "c")[0]]),
      undefined,
    );
    own.place(id(7), translated(placed[0]));
    expect(read(NO_SESSION_RECORDS)).toEqual([]);
  });

  it("makes no statement without a position or without a document", () => {
    const sessions = () => [{ docGuid: X, snapshotBase64: "AAA=" }];
    expect(statePlacing(undefined, sessions)).toBeUndefined();
    expect(statePlacing(3, () => [])).toBeUndefined();
    expect(statePlacing(3, sessions)).toMatchObject({
      onPublishedSeq: 3,
      sessions: sessions(),
    });
  });
});
