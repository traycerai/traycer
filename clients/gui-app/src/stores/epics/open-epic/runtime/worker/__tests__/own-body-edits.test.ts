import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  ArrivedEdits,
  NO_SESSION_RECORDS,
  type SessionRecords,
} from "../../session-records";
import { notePositionRetiredSelfDeletions } from "../../artifact-seed-coverage";
import type { AcknowledgedBodyCarry } from "../named-body-obligations";
import { OwnBodyEdits, statePlacing } from "../own-body-edits";
import { BodyCarryAttempt, OwedBodyWork } from "../owed-body-work";
import {
  captureRendererBodyCut,
  type RendererBodyBasis,
} from "../renderer-body-cut";
import { stageBodyCarries } from "../stage-body-carries";
import { stageBodyObligation } from "../stage-artifact-body-replay";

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

describe("OwnBodyEdits placement checks that outlive a document's open work", () => {
  const mkParaDoc = (guid: string, client: number, text: string | null) => {
    const doc = new Y.Doc({ guid });
    doc.clientID = client;
    if (text !== null) {
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText(text)]);
      doc.getXmlFragment(artifactBodyFragmentName("doc")).push([p]);
    }
    return doc;
  };
  const paraText = (doc: Y.Doc): string =>
    doc
      .getXmlFragment(artifactBodyFragmentName("doc"))
      .toArray()
      .map((p) =>
        p instanceof Y.XmlElement
          ? p
              .toArray()
              .map((t) => (t instanceof Y.XmlText ? t.toJSON() : ""))
              .join("")
          : "",
      )
      .join("|");
  const leaf = (doc: Y.Doc): Y.XmlText => {
    const p = doc.getXmlFragment(artifactBodyFragmentName("doc")).get(0);
    if (!(p instanceof Y.XmlElement)) throw new Error("expected paragraph");
    const t = p.get(0);
    if (!(t instanceof Y.XmlText)) throw new Error("expected XmlText");
    return t;
  };

  it("recognises placed edits across two moves in a row after OwedBodyWork drops", () => {
    const own = new OwnBodyEdits();
    const docB = mkParaDoc("doc-b", 10, "alpha");
    const editor = mkParaDoc("doc-b", 11, null);
    Y.applyUpdate(editor, Y.encodeStateAsUpdate(docB));
    const basis: RendererBodyBasis = {
      update: Y.encodeStateAsUpdate(editor),
      previous: null,
    };
    let raw: Uint8Array = new Uint8Array();
    const rec = (u: Uint8Array) => {
      raw = u;
    };
    editor.on("update", rec);
    leaf(editor).insert(5, " mine");
    editor.off("update", rec);

    // Move 1: B -> C places the edit under C's ids, then OwedBodyWork drops.
    const docC = mkParaDoc("doc-c", 20, "alpha");
    const work1 = OwedBodyWork.on(own);
    const attempt1 = new BodyCarryAttempt();
    const res1 = stageBodyCarries(
      "doc",
      {
        candidate: docC,
        authority: Y.snapshot(docC),
        attempt: attempt1,
        records: new Map([["doc-b", [Y.snapshot(docB)]]]),
      },
      [
        {
          sourceBinding: "bind-b",
          work: work1,
          source: captureRendererBodyCut("doc-b", 1, basis, raw),
        },
      ],
    );
    expect(res1.update).not.toBeNull();
    attempt1.offered();
    expect(paraText(docC)).toBe("alpha mine");

    // Move 2: fresh OwedBodyWork on same OwnBodyEdits moves to A which has C's record.
    const docA = mkParaDoc("doc-a", 30, "alpha mine");
    const work2 = OwedBodyWork.on(own);
    const attempt2 = new BodyCarryAttempt();
    const res2 = stageBodyCarries(
      "doc",
      {
        candidate: docA,
        authority: Y.snapshot(docA),
        attempt: attempt2,
        records: new Map([
          ["doc-b", [Y.snapshot(docB)]],
          ["doc-c", [Y.snapshot(docC)]],
        ]),
      },
      [
        {
          sourceBinding: "bind-b",
          work: work2,
          source: captureRendererBodyCut("doc-b", 1, basis, raw),
        },
      ],
    );
    expect(res2.update).toBeNull();
    expect(paraText(docA)).toBe("alpha mine");
  });

  it("keeps letters not arrived when someone else deleted them in the placed document", () => {
    const own = new OwnBodyEdits();
    const [typed] = type(docOf(1), "z");
    const target = docOf(2);
    const [placed] = type(target, "z");
    own.typed(id(0), typed, undefined);
    own.place(id(0), translated(placed));

    // Someone else deletes the placed letter in D.
    target.getText("body").delete(0, 1);
    const arrived = new ArrivedEdits(
      new Map([[D, [Y.snapshot(target)]]]),
      null,
    );
    own.holdPlacedHolds(arrived);

    expect(own.arrivedAsPlaced(id(0), typed, arrived)).toBe(false);
  });

  it("keeps our own deletion held after OwedBodyWork drops", () => {
    const own = new OwnBodyEdits();
    const src = docOf(1);
    const [typedAdd] = type(src, "z");
    let typedDel: Uint8Array = new Uint8Array();
    src.on("update", (u: Uint8Array) => {
      typedDel = u;
    });
    src.getText("body").delete(0, 1);

    const target = docOf(2);
    const [placedAdd] = type(target, "z");
    let placedDel: Uint8Array = new Uint8Array();
    target.on("update", (u: Uint8Array) => {
      placedDel = u;
    });
    target.getText("body").delete(0, 1);

    own.typed(id(0), typedAdd, undefined);
    own.place(id(0), translated(placedAdd));
    own.typed(id(1), typedDel, undefined);
    own.place(id(1), translated(placedDel));

    const arrived = new ArrivedEdits(
      new Map([[D, [Y.snapshot(target)]]]),
      null,
    );
    own.holdPlacedHolds(arrived);
    expect(own.arrivedAsPlaced(id(0), typedAdd, arrived)).toBe(true);
  });

  it("handles refused placings alone, refused followed by accepted, and split-interval parts", () => {
    const own = new OwnBodyEdits();
    const [typed] = type(docOf(1), "ab");
    const [refusedBytes] = type(docOf(2), "ab");
    const target = docOf(3);
    const [acceptedBytes] = type(target, "ab");

    own.typed(id(0), typed, undefined);
    own.place(id(0), translated(refusedBytes));
    own.refuse(D);

    // Refused alone and absent from server -> not arrived.
    const emptyArrived = new ArrivedEdits(
      new Map([[D, [Y.emptySnapshot]]]),
      null,
    );
    expect(own.arrivedAsPlaced(id(0), typed, emptyArrived)).toBe(false);

    // Refused u1 followed by accepted u2 in the same doc -> arrived (u1 does not poison u2).
    own.place(id(0), translated(acceptedBytes));
    const withAccepted = new ArrivedEdits(
      new Map([[D, [Y.snapshot(target)]]]),
      null,
    );
    expect(own.arrivedAsPlaced(id(0), typed, withAccepted)).toBe(true);

    // Split-interval parts: u1 + u2 arrived while a refused u0 did not -> arrived.
    const ownSplit = new OwnBodyEdits();
    const srcSplit = docOf(4);
    let typedBoth: Uint8Array = new Uint8Array();
    srcSplit.on("update", (u: Uint8Array) => {
      typedBoth = u;
    });
    srcSplit.getText("body").insert(0, "ab");
    const [refusedSplit] = type(docOf(5), "ab");
    const splitDoc = docOf(6);
    const [partA, partB] = type(splitDoc, "ab");
    ownSplit.typed(id(0), typedBoth, undefined);
    ownSplit.place(id(0), translated(refusedSplit));
    ownSplit.refuse(D);
    ownSplit.place(id(0), translated(partA));
    ownSplit.place(id(0), translated(partB));
    const splitArrived = new ArrivedEdits(
      new Map([[D, [Y.snapshot(splitDoc)]]]),
      null,
    );
    expect(ownSplit.arrivedAsPlaced(id(0), typedBoth, splitArrived)).toBe(true);
  });

  it("keeps unclear, recognised, announced, or partial-deletion placements as not arrived", () => {
    const own = new OwnBodyEdits();
    const src = docOf(1);
    const [seed] = type(src, "xy");
    let delBoth: Uint8Array = new Uint8Array();
    src.on("update", (u: Uint8Array) => {
      delBoth = u;
    });
    src.getText("body").delete(0, 2);

    const target = docOf(2);
    Y.applyUpdate(target, seed);
    let delOne: Uint8Array = new Uint8Array();
    target.on("update", (u: Uint8Array) => {
      delOne = u;
    });
    target.getText("body").delete(0, 1);

    // Partial deletion (deleted 1 instead of 2) -> not arrived via arrivedAsPlaced.
    own.typed(id(0), delBoth, undefined);
    own.place(id(0), translated(delOne));
    const arrived = new ArrivedEdits(
      new Map([[D, [Y.snapshot(target)]]]),
      null,
    );
    expect(own.arrivedAsPlaced(id(0), delBoth, arrived)).toBe(false);

    // Recognised and announced only -> not arrived.
    const [typedC] = type(docOf(3), "c");
    own.typed(id(1), typedC, undefined);
    own.place(id(1), { kind: "recognised", placedIn: D });
    own.noteEarlier(id(2), typedC, true, [{ kind: "announced", placedIn: D }]);
    expect(own.arrivedAsPlaced(id(1), typedC, arrived)).toBe(false);
    expect(own.arrivedAsPlaced(id(2), typedC, arrived)).toBe(false);
  });

  it("keeps translated whole writes with different deletions arrived within one run and after restart", () => {
    // Within one run: work.writes path still recognises a translated whole write
    // even when it deleted fewer characters than the source edit.
    const docA = mkParaDoc("doc-a", 10, "hello world");
    const editor = mkParaDoc("doc-a", 11, null);
    Y.applyUpdate(editor, Y.encodeStateAsUpdate(docA));
    const basis: RendererBodyBasis = {
      update: Y.encodeStateAsUpdate(editor),
      previous: null,
    };
    let delAndInsert: Uint8Array = new Uint8Array();
    editor.on("update", (u: Uint8Array) => {
      delAndInsert = u;
    });
    editor.transact(() => {
      leaf(editor).delete(6, 5);
      leaf(editor).insert(6, "there");
    });

    // Document B already lacked "world" (someone else deleted it), so placing
    // onto B inserts "there" with 0 deletions instead of 5.
    const docB = mkParaDoc("doc-b", 20, "hello ");
    const own = new OwnBodyEdits();
    const work = OwedBodyWork.on(own);
    const cut = {
      artifactId: "doc",
      binding: "bind",
      attachment: "att",
      cutId: "bind:1",
      sequence: 1,
      capture: () => captureRendererBodyCut("doc-a", 1, basis, delAndInsert),
      readHeld: () => ({ docGuid: "doc-a", update: delAndInsert, basis }),
      state: () => "recoverable" as const,
      isOwed: () => true,
      workerAttachment: () => null,
      retire: () => {},
    };
    const staged = stageBodyObligation({
      key: "doc",
      target: { docGuid: "doc-b", attachment: "att", hold: "h" },
      fresh: docB,
      work,
      binding: "bind",
      authority: Y.snapshot(docB),
      publishedSeq: 1,
      records: new Map([["doc-a", [Y.snapshot(docA)]]]),
      sources: [],
      edits: [
        {
          source: { docGuid: "doc-a", attachment: "att" },
          sequence: 1,
          update: delAndInsert,
          cut,
        },
      ],
      previous: null,
    });
    if (staged === null) throw new Error("expected staged placement");
    const placedBytes = staged.update;
    const arrivedSameRun = new ArrivedEdits(
      new Map([["doc-b", [Y.snapshot(docB)]]]),
      null,
    );
    expect(
      work.hasArrived(
        "bind",
        captureRendererBodyCut("doc-a", 1, basis, delAndInsert),
        { raw: delAndInsert, typed: delAndInsert },
        arrivedSameRun,
      ),
    ).toBe(true);

    // After restart: followed.notes.earlier path also keeps it arrived.
    const afterRestart = OwedBodyWork.on(new OwnBodyEdits());
    afterRestart.follow(cut, {
      earlier: [{ docGuid: "doc-b", as: placedBytes }],
      add: () => {},
      areLost: () => false,
    });
    expect(
      afterRestart.hasArrived(
        "bind",
        captureRendererBodyCut("doc-a", 1, basis, delAndInsert),
        { raw: delAndInsert, typed: delAndInsert },
        arrivedSameRun,
      ),
    ).toBe(true);
  });

  it("notes earlier places idempotently, preserves restored=true and refused marks, and orders earlier documents first", () => {
    const own = new OwnBodyEdits();
    const [typed] = type(docOf(1), "m");
    const target = docOf(2);
    const [placedEarlier] = type(target, "m");
    const [placedNow] = type(docOf(3), "m");

    // noteTyped runs first with restored=undefined; noteEarlier must still set restored=true.
    own.typed(id(0), typed, undefined);
    own.place(id(0), {
      kind: "translated",
      placedIn: "now-doc",
      update: placedNow,
    });
    own.refuse("now-doc");

    own.noteEarlier(id(0), typed, true, [
      { kind: "translated", placedIn: "old-doc", update: placedEarlier },
      { kind: "announced", placedIn: "announced-doc" },
    ]);
    // Adding the cut a second time must not duplicate placements or drop refused marks.
    own.noteEarlier(id(0), typed, true, [
      {
        kind: "translated",
        placedIn: "old-doc",
        update: new Uint8Array(placedEarlier),
      },
      { kind: "announced", placedIn: "announced-doc" },
    ]);

    expect(own.read(id(0))?.restored).toBe(true);
    // Earlier documents come strictly before this run's documents.
    expect(own.documents()).toEqual(["old-doc", "announced-doc", X, "now-doc"]);
    // Refused mark on now-doc survived repeated noteEarlier: readPlaced skips refused now-doc.
    expect(
      own.readPlaced(
        {
          docGuid: "other-doc",
          holds: Y.emptySnapshot,
          records: NO_SESSION_RECORDS,
        },
        [],
      ),
    ).toEqual([]);
  });

  it("lets the bytes typed in this run stand over bytes noted only from an earlier run", () => {
    const own = new OwnBodyEdits();
    const [fromJournal] = type(docOf(1), "m");
    const [typedNow] = type(docOf(4), "m");
    own.noteEarlier(id(0), fromJournal, true, [
      { kind: "announced", placedIn: "announced-doc" },
    ]);
    expect(own.read(id(0))?.typed).toBe(fromJournal);

    own.typed(id(0), typedNow, undefined);
    expect(own.read(id(0))?.typed).toBe(typedNow);
    expect(own.read(id(0))?.restored).toBe(true);

    // Later calls keep the first bytes this run noted, as before.
    own.typed(id(0), fromJournal, undefined);
    expect(own.read(id(0))?.typed).toBe(typedNow);
  });

  it("settles an edit an earlier run placed by its earlier places only, as the work following it does", () => {
    const own = new OwnBodyEdits();
    const [typed] = type(docOf(1), "m");
    const shown = docOf(2);
    Y.applyUpdate(shown, typed);
    own.noteEarlier(id(0), typed, undefined, [
      { kind: "native", placedIn: "old-doc" },
    ]);
    own.place(id(0), { kind: "native", placedIn: "now-doc" });

    // Nothing is known of the earlier place; this run's place shows the letter.
    const arrived = new ArrivedEdits(
      new Map([
        [X, [Y.emptySnapshot]],
        ["now-doc", [Y.snapshot(shown)]],
      ]),
      null,
    );
    const calls: string[] = [];
    own.settleEarlier({
      knows: (docGuid) => arrived.knows(docGuid),
      showsAll: (docGuid) => arrived.showsAll(docGuid),
      has: (docGuid, edit, update) => arrived.has(docGuid, edit, update),
      settle: (docGuid) => {
        calls.push(`settle ${docGuid}`);
      },
      doubt: (docGuid) => {
        calls.push(`doubt ${docGuid}`);
      },
    });
    expect(calls).toEqual([`doubt ${X}`]);
  });

  it("keeps readPlaced identical before and after noteEarlier (including restart and announced)", () => {
    const baseline = world("cat");
    baseline.own.place(id(0), translated(baseline.placed[0]));
    const expected = baseline.read(NO_SESSION_RECORDS);

    const withEarlier = world("cat");
    withEarlier.own.noteEarlier(id(0), type(docOf(1), "c")[0], true, [
      {
        kind: "translated",
        placedIn: "pre-restart-doc",
        update: baseline.placed[0],
      },
      { kind: "announced", placedIn: "announced-doc" },
    ]);
    // Also a restored edit that was never noted in this run via typed/place.
    const [onlyEarlier] = type(docOf(9), "q");
    withEarlier.own.noteEarlier(
      { binding: "window", docGuid: "other-earlier", sequence: 99 },
      onlyEarlier,
      true,
      [{ kind: "translated", placedIn: D, update: baseline.placed[0] }],
    );
    withEarlier.own.place(id(0), translated(withEarlier.placed[0]));
    expect(withEarlier.read(NO_SESSION_RECORDS)).toEqual(expected);
  });

  it("answers for an earlier run's deletions the same while the work follows the edit and once that work is dropped", () => {
    const src = docOf(1);
    const [seed] = type(src, "ab");
    let delA: Uint8Array = new Uint8Array();
    src.on("update", (u: Uint8Array) => {
      delA = u;
    });
    src.getText("body").delete(0, 1);

    const basis: RendererBodyBasis = { update: seed, previous: null };
    const cut = {
      artifactId: "doc",
      binding: "bind",
      attachment: "att",
      cutId: "bind:1",
      sequence: 1,
      capture: () => captureRendererBodyCut(X, 1, basis, delA),
      readHeld: () => ({
        docGuid: X,
        update: delA,
        basis: { ...basis, restored: true as const },
      }),
      state: () => "recoverable" as const,
      isOwed: () => true,
      workerAttachment: () => null,
      retire: () => {},
    };

    // Case 1: earlier announced place with no server arrival -> doubts X (same as notedEarlier).
    const ownDoubt = new OwnBodyEdits();
    const workDoubt = OwedBodyWork.on(ownDoubt);
    workDoubt.follow(cut, {
      earlier: [{ docGuid: D, as: "announced" }],
      add: () => {},
      areLost: () => false,
    });
    // The second one follows nothing: only the noted edits can answer.
    for (const work of [workDoubt, OwedBodyWork.on(ownDoubt)]) {
      const arrived = new ArrivedEdits(
        new Map([
          [X, [Y.emptySnapshot]],
          [D, [Y.emptySnapshot]],
        ]),
        null,
      );
      arrived.hold({ sourceDocGuid: X }, () => ({
        structs: new Map(),
        deletes: Y.decodeUpdate(delA).ds,
      }));
      work.holdPlaced(arrived);
      expect(arrived.unansweredDeletes(X)).toBeDefined();
    }

    // Case 2: earlier translated place IS in D -> settles X (no doubt).
    const docD = docOf(2);
    Y.applyUpdate(docD, seed);
    let placedDel: Uint8Array = new Uint8Array();
    docD.on("update", (u: Uint8Array) => {
      placedDel = u;
    });
    docD.getText("body").delete(0, 1);

    const ownSettled = new OwnBodyEdits();
    const workSettled = OwedBodyWork.on(ownSettled);
    workSettled.follow(cut, {
      earlier: [{ docGuid: D, as: placedDel }],
      add: () => {},
      areLost: () => false,
    });
    // The second one follows nothing: only the noted edits can answer.
    for (const work of [workSettled, OwedBodyWork.on(ownSettled)]) {
      const arrived = new ArrivedEdits(
        new Map([
          [X, [Y.emptySnapshot]],
          [D, [Y.snapshot(docD)]],
        ]),
        null,
      );
      arrived.hold({ sourceDocGuid: X }, () => ({
        structs: new Map(),
        deletes: Y.decodeUpdate(delA).ds,
      }));
      work.holdPlaced(arrived);
      expect(arrived.unansweredDeletes(X)).toBeUndefined();
    }

    // Case 3: the device kept every place of an edit, one of them only
    // announced, and the typed bytes are shown there -> settles X, no doubt.
    const docShown = docOf(3);
    Y.applyUpdate(docShown, seed);
    Y.applyUpdate(docShown, delA);
    const keptCut = {
      ...cut,
      readHeld: () => ({ docGuid: X, update: delA, basis }),
    };
    const ownShown = new OwnBodyEdits();
    const workShown = OwedBodyWork.on(ownShown);
    workShown.follow(keptCut, {
      earlier: [{ docGuid: D, as: "announced" }],
      add: () => {},
      areLost: () => false,
    });
    // The second one follows nothing: only the noted edits can answer.
    for (const work of [workShown, OwedBodyWork.on(ownShown)]) {
      const arrived = new ArrivedEdits(
        new Map([
          [X, [Y.emptySnapshot]],
          [D, [Y.snapshot(docShown)]],
        ]),
        null,
      );
      arrived.hold({ sourceDocGuid: X }, () => ({
        structs: new Map(),
        deletes: Y.decodeUpdate(delA).ds,
      }));
      work.holdPlaced(arrived);
      expect(arrived.unansweredDeletes(X)).toBeUndefined();
    }
  });
});
