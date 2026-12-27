import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import {
  checkedPlacing,
  stillCovers,
  joinedRequirements,
} from "../held-deletion";
import { readBodyBatchProof } from "../body-update-coverage";
import { MAX_ARTIFACT_SESSION_RECORDS } from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  ArrivedEdits,
  askedDocuments,
  heldLast,
  heldSince,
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
  const arrived = new ArrivedEdits(
    readSessionRecords(records, undefined, undefined),
    null,
  );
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
  const records = readSessionRecords(
    [recordOf([first], null)],
    undefined,
    undefined,
  );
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

it("speaks for no edit any more, once the document has changed, when nothing had arrived", () => {
  const records = readSessionRecords(
    [{ result: "nothing", docGuid: TYPED }],
    70,
    undefined,
  );
  const showsAll = (known: typeof records) =>
    new ArrivedEdits(known, null).showsAll(TYPED);

  expect(showsAll(records)).toBe(true);
  expect(showsAll(outdatedRecords(records))).toBe(false);
});

it.each([
  { typedOn: [70, 71], counted: true },
  { typedOn: [71, 69], counted: false },
  { typedOn: [undefined, 71], counted: false },
])(
  "says that nothing arrived of edits typed on version 70 or later, not of all typed on $typedOn",
  ({ typedOn, counted }) => {
    const { text, edit } = writer();
    const records = readSessionRecords(
      [{ result: "nothing", docGuid: TYPED }],
      70,
      undefined,
    );
    const arrived = new ArrivedEdits(records, null);
    const typedAndDeleted = [
      edit(() => text.insert(0, "a")),
      edit(() => text.delete(0, 1)),
    ];
    for (const [index, knownSeq] of typedOn.entries())
      arrived.hold({ sourceDocGuid: TYPED, knownSeq }, () =>
        readBodyBatchProof(typedAndDeleted[index]),
      );

    expect(arrived.showsAll(TYPED)).toBe(counted);
    expect(arrived.unansweredDeletes(TYPED) === undefined).toBe(counted);
  },
);

it.each([
  { knownSeqs: [72, 70, 71], since: 70 },
  { knownSeqs: [70, undefined], since: undefined },
  { knownSeqs: [], since: undefined },
])(
  "names version $since for edits typed at $knownSeqs",
  ({ knownSeqs, since }) => {
    expect(heldSince(knownSeqs)).toBe(since);
  },
);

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
    readSessionRecords(
      asked.map((docGuid) => ({ docGuid, snapshotBase64 })),
      undefined,
      undefined,
    ),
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

it("requires the exact deletion after the statement limits, even when writes join", () => {
  const { text, edit } = writer();
  const first = edit(() => text.insert(0, "words"));
  const remove = edit(() => text.delete(0, 5));
  const source = { docGuid: TYPED, knownSeq: 70, update: remove };
  const opening = { stamp: "lane", docGuid: "new", expires: 90 };
  const records = readSessionRecords(
    [{ docGuid: TYPED, result: "nothing" }],
    70,
    opening,
  );
  const full = {
    placedId: "test",
    onPublishedSeq: 70,
    sessions: [recordOf([first, remove], null)],
  };
  const inserts = [recordOf([first], null)];
  const check = (sessions: typeof full.sessions) =>
    checkedPlacing(records, "new", [source], { ...full, sessions });
  expect(check([])).toBeUndefined();
  expect(check(inserts)).toBeUndefined();
  expect(
    checkedPlacing(
      records,
      "new",
      [source, { ...source, knownSeq: undefined }],
      full,
    ),
  ).toBeUndefined();
  expect(
    checkedPlacing(records, "new", [source], { ...full, onPublishedSeq: 71 }),
  ).toBeUndefined();
  const placed = check(full.sessions);
  if (!placed?.required) throw new Error("missing deletion");
  expect(stillCovers(placed)).toBe(true);
  expect(stillCovers({ ...placed, sessions: inserts })).toBe(false);
  expect(stillCovers({ ...placed, sessions: [] })).toBe(false);
  const next = { ...placed, required: { ...placed.required, expires: 110 } };
  expect(joinedRequirements(placed, next)?.expires).toBe(90);
  expect(
    joinedRequirements(placed, {
      ...next,
      required: { ...next.required, stamp: "reopened" },
    })?.stamp,
  ).not.toBe("reopened");
});

it("requires both disjoint deletions when another write restates their session", () => {
  const { text, edit } = writer();
  const first = edit(() => text.insert(0, "words stand here"));
  const remove = edit(() => text.delete(0, 5));
  const last = edit(() => text.delete(7, 4));
  const opening = { stamp: "session", docGuid: "other", expires: 123 };
  const records = readSessionRecords(
    [{ docGuid: TYPED, result: "nothing" }],
    70,
    opening,
  );
  const source = { docGuid: TYPED, knownSeq: 70 };
  const both = [
    { ...source, update: remove },
    { ...source, update: last },
  ];
  const partial = {
    placedId: "test",
    onPublishedSeq: 70,
    sessions: [recordOf([first, remove], null)],
  };
  expect(checkedPlacing(records, "other", both, partial)).toBeUndefined();
  const full = checkedPlacing(records, "other", both, {
    ...partial,
    sessions: [recordOf([first, remove, last], null)],
  });
  if (!full) throw new Error("expected both deletions");
  expect(stillCovers({ ...full, sessions: partial.sessions })).toBe(false);
});
