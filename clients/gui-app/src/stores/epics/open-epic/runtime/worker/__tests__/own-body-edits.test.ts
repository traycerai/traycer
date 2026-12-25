import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { NO_SESSION_RECORDS, type SessionRecords } from "../../session-records";
import { notePositionRetiredSelfDeletions } from "../../artifact-seed-coverage";
import type { AcknowledgedBodyCarry } from "../named-body-obligations";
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

  it("keeps older deletions when one GC-enabled change types s and deletes s, i, h", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    source.getText("body").insert(0, "while thi");
    target.getText("body").insert(0, "while thi");
    const baseRecord = Y.snapshot(source);
    let sourceEdit: Uint8Array = new Uint8Array();
    source.on("update", (u: Uint8Array) => {
      sourceEdit = u;
    });
    source.transact(() => {
      const text = source.getText("body");
      text.insert(text.length, "s");
      text.delete(text.length - 3, 3);
    });
    let targetEdit: Uint8Array = new Uint8Array();
    target.on("update", (u: Uint8Array) => {
      targetEdit = u;
    });
    target.transact(() => {
      const text = target.getText("body");
      text.delete(text.length - 2, 2);
    });
    own.typed(id(0), sourceEdit, undefined);
    own.place(id(0), translated(targetEdit));
    const [{ snapshotBase64 }] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: new Map([[X, [baseRecord]]]),
      },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(Object.fromEntries(stated.sv)).toEqual({ 1: 10 });
    expect(stated.ds.clients.get(1)).toMatchObject([{ clock: 7, len: 3 }]);
  });

  it("keeps older and self deletions when one GC-enabled change types st and deletes t and i", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    source.getText("body").insert(0, "while thi");
    target.getText("body").insert(0, "while thi");
    const baseRecord = Y.snapshot(source);
    let sourceEdit: Uint8Array = new Uint8Array();
    source.on("update", (u: Uint8Array) => {
      sourceEdit = u;
    });
    source.transact(() => {
      const text = source.getText("body");
      text.insert(text.length, "st");
      text.delete(text.length - 1, 1);
      text.delete(8, 1);
    });
    let targetEdit: Uint8Array = new Uint8Array();
    target.on("update", (u: Uint8Array) => {
      targetEdit = u;
    });
    target.transact(() => {
      const text = target.getText("body");
      text.insert(text.length, "s");
      text.delete(8, 1);
    });
    own.typed(id(0), sourceEdit, undefined);
    own.place(id(0), translated(targetEdit));
    const [{ snapshotBase64 }] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: new Map([[X, [baseRecord]]]),
      },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(Object.fromEntries(stated.sv)).toEqual({ 1: 11 });
    expect(stated.ds.clients.get(1)).toMatchObject([
      { clock: 8, len: 1 },
      { clock: 10, len: 1 },
    ]);
  });

  it("does not claim a self-deletion when that letter still stands in the new document", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    source.getText("body").insert(0, "while thi");
    target.getText("body").insert(0, "while thi");
    const baseRecord = Y.snapshot(source);
    let sourceEdit: Uint8Array = new Uint8Array();
    source.on("update", (u: Uint8Array) => {
      sourceEdit = u;
    });
    source.transact(() => {
      const text = source.getText("body");
      text.insert(text.length, "st");
      text.delete(text.length - 1, 1);
      text.delete(8, 1);
    });
    let targetEdit: Uint8Array = new Uint8Array();
    target.on("update", (u: Uint8Array) => {
      targetEdit = u;
    });
    target.transact(() => {
      const text = target.getText("body");
      text.insert(text.length, "st");
      text.delete(8, 1);
    });
    own.typed(id(0), sourceEdit, undefined);
    own.place(id(0), translated(targetEdit));
    const [{ snapshotBase64 }] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: new Map([[X, [baseRecord]]]),
      },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(stated.ds.clients.get(1)).toBeUndefined();
  });

  it("states a single-edit insert-and-delete no-op when unplaced", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    source.getText("body").insert(0, "while thi");
    target.getText("body").insert(0, "while thi");
    const baseRecord = Y.snapshot(source);
    const updates: Uint8Array[] = [];
    source.on("update", (u: Uint8Array) => updates.push(u));
    source.transact(() => {
      const text = source.getText("body");
      text.insert(text.length, "s");
      text.delete(text.length - 1, 1);
    });
    source.getText("body").insert(source.getText("body").length, "x");
    const [targetX] = type(target, "x");
    own.typed(id(0), updates[0], undefined);
    own.typed(id(1), updates[1], undefined);
    own.place(id(1), translated(targetX));
    const [{ snapshotBase64 }] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: new Map([[X, [baseRecord]]]),
      },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(Object.fromEntries(stated.sv)).toEqual({ 1: 11 });
    expect(stated.ds.clients.get(1)).toMatchObject([{ clock: 9, len: 1 }]);
  });

  it("bridges seed-81 self-deleted letters with GC on via noteGone", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    source.getText("body").insert(0, "while thi");
    target.getText("body").insert(0, "while thi");
    const baseRecord = Y.snapshot(source);
    const sourceUpdates: Uint8Array[] = [];
    source.on("update", (u: Uint8Array) => sourceUpdates.push(u));
    const sText = source.getText("body");
    sText.insert(sText.length, "s"); // 0: clock 9
    sText.delete(9, 1); // 1: del s
    sText.delete(8, 1); // 2: del i
    sText.delete(7, 1); // 3: del h
    sText.insert(7, "h"); // 4: clock 10
    sText.insert(8, "i"); // 5: clock 11
    sText.insert(9, "s"); // 6: clock 12

    const targetUpdates: Uint8Array[] = [];
    target.on("update", (u: Uint8Array) => targetUpdates.push(u));
    const tText = target.getText("body");
    tText.delete(8, 1); // del i
    tText.delete(7, 1); // del h
    tText.insert(7, "h");
    tText.insert(8, "i");
    tText.insert(9, "s");

    own.noteGone(X, [sourceUpdates[0], sourceUpdates[1]]);
    for (let i = 2; i < sourceUpdates.length; i += 1) {
      own.typed(id(i), sourceUpdates[i], undefined);
      own.place(id(i), translated(targetUpdates[i - 2]));
    }
    const [{ snapshotBase64 }] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: new Map([[X, [baseRecord]]]),
      },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(Object.fromEntries(stated.sv)).toEqual({ 1: 13 });
    expect(stated.ds.clients.get(1)).toMatchObject([{ clock: 7, len: 3 }]);
  });

  it("notes nothing when typed letters are position-covered but their deletion is not", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const catUpdates = type(source, "cat");
    const delUpdates: Uint8Array[] = [];
    source.on("update", (u: Uint8Array) => delUpdates.push(u));
    source.getText("body").delete(0, 3);

    const makeCut = (
      sequence: number,
      rawUpdate: Uint8Array,
      publishedSeq: number | null,
    ): AcknowledgedBodyCarry => ({
      artifactId: "art-1",
      binding: "window",
      attachment: "att-1",
      cutId: `cut-${String(sequence)}`,
      publishedSeq,
      source: {
        sourceDocGuid: X,
        includedLocalSequence: sequence,
        baseUpdate: new Uint8Array(),
        localUpdate: rawUpdate,
        rawUpdate,
      },
    });
    const archive = [
      ...catUpdates.map((u, i) => makeCut(i, u, 13)),
      makeCut(catUpdates.length, delUpdates[0], null),
    ];
    notePositionRetiredSelfDeletions(archive, 14, own);
    const target = docOf(2);
    expect(
      own.readPlaced(
        {
          docGuid: D,
          holds: Y.snapshot(target),
          records: NO_SESSION_RECORDS,
        },
        [],
      ),
    ).toEqual([]);
  });

  it("notes position-retired self-deletions even when the server has no record for the source document", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    const sourceUpdates: Uint8Array[] = [];
    source.on("update", (u: Uint8Array) => sourceUpdates.push(u));
    source.getText("body").insert(0, "s");
    source.getText("body").delete(0, 1);
    source.getText("body").insert(0, "h");
    source.getText("body").insert(1, "i");
    const targetUpdates = type(target, "hi");

    const archive: AcknowledgedBodyCarry[] = [0, 1].map((seq) => ({
      artifactId: "art-1",
      binding: "window",
      attachment: "att-1",
      cutId: `cut-${String(seq)}`,
      publishedSeq: 13,
      source: {
        sourceDocGuid: X,
        includedLocalSequence: seq,
        baseUpdate: new Uint8Array(),
        localUpdate: sourceUpdates[seq],
        rawUpdate: sourceUpdates[seq],
      },
    }));
    notePositionRetiredSelfDeletions(archive, 13, own);
    own.typed(id(2), sourceUpdates[2], undefined);
    own.place(id(2), translated(targetUpdates[0]));
    own.typed(id(3), sourceUpdates[3], undefined);
    own.place(id(3), translated(targetUpdates[1]));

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
    expect(stated.ds.clients.get(1)).toMatchObject([{ clock: 0, len: 1 }]);
  });

  it("bridges a typo that was selected, typed over, and then deleted", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    source.getText("body").insert(0, "while thi");
    target.getText("body").insert(0, "while thi");
    const baseRecord = Y.snapshot(source);
    const sourceUpdates: Uint8Array[] = [];
    source.on("update", (u: Uint8Array) => sourceUpdates.push(u));
    const sText = source.getText("body");
    sText.insert(9, "x"); // 0: clock 9
    source.transact(() => {
      sText.delete(9, 1);
      sText.insert(9, "y"); // 1: del 9, clock 10
    });
    sText.delete(9, 1); // 2: del 10
    sText.delete(8, 1); // 3: del 8 (i)
    sText.insert(8, "z"); // 4: clock 11

    const targetUpdates: Uint8Array[] = [];
    target.on("update", (u: Uint8Array) => targetUpdates.push(u));
    const tText = target.getText("body");
    tText.delete(8, 1);
    tText.insert(8, "z");

    const archive: AcknowledgedBodyCarry[] = [0, 1, 2].map((seq) => ({
      artifactId: "art-1",
      binding: "window",
      attachment: "att-1",
      cutId: `cut-${String(seq)}`,
      publishedSeq: 13,
      source: {
        sourceDocGuid: X,
        includedLocalSequence: seq,
        baseUpdate: new Uint8Array(),
        localUpdate: sourceUpdates[seq],
        rawUpdate: sourceUpdates[seq],
      },
    }));
    const records: SessionRecords = new Map([[X, [baseRecord]]]);
    notePositionRetiredSelfDeletions(archive, 13, own);
    own.typed(id(3), sourceUpdates[3], undefined);
    own.place(id(3), translated(targetUpdates[0]));
    own.typed(id(4), sourceUpdates[4], undefined);
    own.place(id(4), translated(targetUpdates[1]));

    const [{ snapshotBase64 }] = own.readPlaced(
      { docGuid: D, holds: Y.snapshot(target), records },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(Object.fromEntries(stated.sv)).toEqual({ 1: 12 });
    expect(stated.ds.clients.get(1)).toMatchObject([{ clock: 8, len: 3 }]);
  });

  it("omits already-recorded self-deleted typos when building the statement", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    const updates: Uint8Array[] = [];
    source.on("update", (u: Uint8Array) => updates.push(u));
    source.getText("body").insert(0, "a");
    source.getText("body").delete(0, 1);
    const afterFirst = Y.snapshot(source);
    source.getText("body").insert(0, "b");
    source.getText("body").delete(0, 1);
    const afterBoth = Y.snapshot(source);

    const archive: AcknowledgedBodyCarry[] = updates.map((rawUpdate, seq) => ({
      artifactId: "art-1",
      binding: "window",
      attachment: "att-1",
      cutId: `cut-${String(seq)}`,
      publishedSeq: 13,
      source: {
        sourceDocGuid: X,
        includedLocalSequence: seq,
        baseUpdate: new Uint8Array(),
        localUpdate: rawUpdate,
        rawUpdate,
      },
    }));
    notePositionRetiredSelfDeletions(archive, 13, own);

    // Without records, both typos are stated; once records arrive, only what
    // the record does not already reach remains in the statement.
    const [withoutRecord] = own.readPlaced(
      { docGuid: D, holds: Y.snapshot(target), records: NO_SESSION_RECORDS },
      [],
    );
    const statedAll = Y.decodeSnapshot(
      Uint8Array.from(atob(withoutRecord.snapshotBase64), (c) =>
        c.charCodeAt(0),
      ),
    );
    expect(Object.fromEntries(statedAll.sv)).toEqual({ 1: 2 });
    expect(statedAll.ds.clients.get(1)).toMatchObject([{ clock: 0, len: 2 }]);

    const [withFirstRecord] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: new Map([[X, [afterFirst]]]),
      },
      [],
    );
    const statedSecondOnly = Y.decodeSnapshot(
      Uint8Array.from(atob(withFirstRecord.snapshotBase64), (c) =>
        c.charCodeAt(0),
      ),
    );
    expect(Object.fromEntries(statedSecondOnly.sv)).toEqual({ 1: 2 });
    expect(statedSecondOnly.ds.clients.get(1)).toMatchObject([
      { clock: 1, len: 1 },
    ]);

    expect(
      own.readPlaced(
        {
          docGuid: D,
          holds: Y.snapshot(target),
          records: new Map([[X, [afterBoth]]]),
        },
        [],
      ),
    ).toEqual([]);
  });

  it("bridges a partly deleted edit when st is typed and t is deleted later", () => {
    const own = new OwnBodyEdits();
    const source = docOf(1);
    const target = docOf(2);
    const sourceUpdates: Uint8Array[] = [];
    source.on("update", (u: Uint8Array) => sourceUpdates.push(u));
    source.getText("body").insert(0, "st"); // 0: clocks 0..1
    const afterKeep = Y.snapshot(source);
    source.getText("body").delete(1, 1); // 1: del 1 (t)
    source.getText("body").insert(1, "u"); // 2: clock 2

    const targetUpdates: Uint8Array[] = [];
    target.on("update", (u: Uint8Array) => targetUpdates.push(u));
    target.getText("body").insert(0, "s");
    target.getText("body").insert(1, "u");

    // Suppose the server's saved record already holds clock 0 ("s") while the
    // partly deleted edit "st" and the later deletion of "t" were retired by
    // chain position.
    const savedPrefix = Y.decodeSnapshot(Y.encodeSnapshot(afterKeep));
    savedPrefix.sv.set(1, 1);

    const archive: AcknowledgedBodyCarry[] = [0, 1].map((seq) => ({
      artifactId: "art-1",
      binding: "window",
      attachment: "att-1",
      cutId: `cut-${String(seq)}`,
      publishedSeq: 13,
      source: {
        sourceDocGuid: X,
        includedLocalSequence: seq,
        baseUpdate: new Uint8Array(),
        localUpdate: sourceUpdates[seq],
        rawUpdate: sourceUpdates[seq],
      },
    }));
    notePositionRetiredSelfDeletions(archive, 13, own);
    own.typed(id(2), sourceUpdates[2], undefined);
    own.place(id(2), translated(targetUpdates[1]));

    const [{ snapshotBase64 }] = own.readPlaced(
      {
        docGuid: D,
        holds: Y.snapshot(target),
        records: new Map([[X, [savedPrefix]]]),
      },
      [],
    );
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(Object.fromEntries(stated.sv)).toEqual({ 1: 3 });
    expect(stated.ds.clients.get(1)).toMatchObject([{ clock: 1, len: 1 }]);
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
