import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { readBodyBatchProof } from "../body-update-coverage";
import { MAX_ARTIFACT_SESSION_RECORDS } from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  ArrivedEdits,
  askedDocuments,
  heldLast,
  outdatedRecords,
  readSessionRecords,
} from "../session-records";

const TYPED = "typed";

/** A document one person types in, with each of their edits. */
function writer() {
  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  const text = doc.getText("body");
  const edit = (change: () => void): Uint8Array => {
    const before = Y.encodeStateVector(doc);
    doc.transact(change);
    const update = Y.encodeStateAsUpdate(doc, before);
    return update;
  };
  return { doc, text, edit };
}

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

/** What a server that has `updates` says of the document they were made in. */
function recordOf(
  updates: readonly Uint8Array[],
  change: ((doc: Y.Doc) => void) | null,
) {
  const server = new Y.Doc();
  onTestFinished(() => server.destroy());
  for (const update of updates) Y.applyUpdate(server, update);
  change?.(server);
  return {
    docGuid: TYPED,
    snapshotBase64: base64(Y.encodeSnapshot(Y.snapshot(server))),
  };
}

/** Whether each of `held` has arrived by `records`. */
function arrivals(
  records: Parameters<typeof readSessionRecords>[0],
  held: readonly Uint8Array[],
): boolean[] {
  const arrived = new ArrivedEdits(readSessionRecords(records), null);
  for (const update of held)
    arrived.hold({ sourceDocGuid: TYPED }, () => readBodyBatchProof(update));
  return held.map((update) =>
    arrived.has(TYPED, readBodyBatchProof(update), () => update),
  );
}

describe("an edit has arrived", () => {
  it("where a record of its document names it, and not the edits after it", () => {
    const { text, edit } = writer();
    const held = ["a", "b", "c"].map((key) =>
      edit(() => text.insert(text.length, key)),
    );
    expect(arrivals([recordOf(held.slice(0, 2), null)], held)).toEqual([
      true,
      true,
      false,
    ]);
    expect(arrivals([], held)).toEqual([false, false, false]);
  });

  it("not where the record is of another document", () => {
    const { text, edit } = writer();
    const held = [edit(() => text.insert(0, "a"))];
    expect(
      arrivals([{ ...recordOf(held, null), docGuid: "another" }], held),
    ).toEqual([false]);
  });

  it("not where the record cannot be read, and another record still counts", () => {
    const { text, edit } = writer();
    const held = [edit(() => text.insert(0, "a"))];
    const record = recordOf(held, null);
    const broken = [
      "",
      "not base64!",
      record.snapshotBase64.slice(0, 4),
      base64(new Uint8Array([255, 255, 255])),
    ].map((snapshotBase64) => ({ docGuid: TYPED, snapshotBase64 }));
    expect(arrivals(broken, held)).toEqual([false]);
    expect(arrivals([...broken, record], held)).toEqual([true]);
  });

  it("not where its letters were deleted, since another version won over them", () => {
    const { text, edit } = writer();
    const held = [
      edit(() => text.insert(0, "one")),
      edit(() => text.insert(3, "two")),
    ];
    const record = recordOf(held, (doc) => doc.getText("body").delete(4, 1));
    expect(arrivals([record], held)).toEqual([true, false]);
  });

  it("where the writer deleted its letters in an edit that arrived too", () => {
    const { text, edit } = writer();
    const held = [
      edit(() => text.insert(0, "lx")),
      edit(() => text.delete(1, 1)),
      edit(() => text.insert(1, "ocal")),
    ];
    expect(arrivals([recordOf(held, null)], held)).toEqual([true, true, true]);
    // The letter was still there when only the first edit had arrived.
    expect(arrivals([recordOf(held.slice(0, 1), null)], held)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("where only its marks were cleaned up", () => {
    const { doc, text, edit } = writer();
    const typed = edit(() => text.insert(0, "alpha"));
    const bold = edit(() => text.format(0, 5, { bold: true }));
    const server = new Y.Doc();
    onTestFinished(() => server.destroy());
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
    server.getText("body").format(0, 5, { bold: null });
    const record = {
      docGuid: TYPED,
      snapshotBase64: base64(Y.encodeSnapshot(Y.snapshot(server))),
    };
    expect(Y.snapshot(server).ds.clients.size).toBeGreaterThan(0);
    expect(arrivals([record], [typed, bold])).toEqual([true, true]);
  });

  it("where it was made in the very document it is placed in", () => {
    const { doc, text, edit } = writer();
    const first = edit(() => text.insert(0, "a"));
    const holds = Y.snapshot(doc);
    const second = edit(() => text.insert(1, "b"));
    const arrived = new ArrivedEdits(new Map(), { docGuid: TYPED, holds });
    const has = (update: Uint8Array): boolean =>
      arrived.has(TYPED, readBodyBatchProof(update), () => update);
    expect([first, second].map(has)).toEqual([true, false]);
  });
});

it("says nothing of an edit it does not name once the document has changed", () => {
  const { text, edit } = writer();
  const [first, second] = ["a", "b"].map((key) =>
    edit(() => text.insert(text.length, key)),
  );
  const records = readSessionRecords([recordOf([first], null)]);
  const read = (known: typeof records) => {
    const arrived = new ArrivedEdits(known, null);
    return {
      arrived: [first, second].map((update) =>
        arrived.has(TYPED, readBodyBatchProof(update), () => update),
      ),
      showsAll: arrived.showsAll(TYPED),
    };
  };

  expect(read(records)).toEqual({ arrived: [true, false], showsAll: true });
  expect(read(outdatedRecords(records))).toEqual({
    arrived: [true, false],
    showsAll: false,
  });
});

it("a question names the latest documents it can hold, and of the others it stays unknown what arrived", () => {
  const { text, edit } = writer();
  const typed = edit(() => text.insert(0, "a"));
  const deleted = edit(() => text.delete(0, 1));
  const later = Array.from(
    { length: MAX_ARTIFACT_SESSION_RECORDS },
    (_, index) => `later-${String(index)}`,
  );
  const asked = askedDocuments("served", [TYPED, "served", ...later]);
  expect(asked).toEqual(later);

  // The server knows every document, and answers for those it was asked about.
  const { snapshotBase64 } = recordOf([typed, deleted], null);
  const arrived = new ArrivedEdits(
    readSessionRecords(asked.map((docGuid) => ({ docGuid, snapshotBase64 }))),
    null,
  );
  for (const update of [typed, deleted])
    arrived.hold({ sourceDocGuid: TYPED }, () => readBodyBatchProof(update));
  expect(arrived.knows(TYPED)).toBe(false);
  // Undefined would let the deletion be repeated.
  expect(arrived.unansweredDeletes(TYPED)).toBeDefined();
  expect(arrived.unansweredDeletes(later[0])).toBeUndefined();
});

it("asks about the document of a held edit that was placed in many since", () => {
  const placedIn = Array.from(
    { length: MAX_ARTIFACT_SESSION_RECORDS },
    (_, index) => `later-${String(index)}`,
  );
  const documents = heldLast([TYPED, ...placedIn], [TYPED]);
  expect(askedDocuments("served", documents)).toEqual([
    ...placedIn.slice(1),
    TYPED,
  ]);
});
